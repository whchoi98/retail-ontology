import {
  Stack,
  StackProps,
  Tags,
  CfnOutput,
  Duration,
  Environment,
  RemovalPolicy,
} from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import { experimental as cfExperimental } from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import * as iam from 'aws-cdk-lib/aws-iam';

export interface EdgeStackProps extends StackProps {
  readonly projectName: string;
  readonly envName: string;
  readonly edgeEnv: Environment;
  readonly alb: elbv2.IApplicationLoadBalancer;
  /** Shared secret sent as X-Origin-Auth-Token CF custom origin header.
   *  API enforces this header — defense-in-depth even though CF↔ALB is HTTP.
   *  Resolved via Secrets Manager dynamic ref at deploy time. */
  readonly originAuthSecret: secretsmanager.ISecret;
  /** Viewer-facing alias (e.g. retail-ontology.whchoi.net). Route53 lives
   *  outside this app; only the CloudFront alias + Cognito URLs are managed. */
  readonly customDomain?: string;
  /** ACM certificate UUID in us-east-1 for customDomain. The ARN is built
   *  with this stack's account so no account ID is committed. */
  readonly customDomainCertId?: string;
}

export class EdgeStack extends Stack {
  public readonly userPool: cognito.IUserPool;
  public readonly userPoolClient: cognito.IUserPoolClient;
  public readonly userPoolDomain: cognito.IUserPoolDomain;
  public readonly distribution: cloudfront.IDistribution;

  constructor(scope: Construct, id: string, props: EdgeStackProps) {
    super(scope, id, props);

    const { projectName, envName, alb, originAuthSecret, customDomain, customDomainCertId } = props;
    if (customDomain && !customDomainCertId) {
      throw new Error('customDomain requires customDomainCertId (ACM cert in us-east-1)');
    }
    const isProd = envName === 'prod';
    const removalPolicy = isProd ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;
    const namePrefix = `${projectName}-${envName}`;

    // -------------------------------------------------------------------
    // 1. Cognito User Pool (admin-managed, self-signup off, MFA optional)
    // -------------------------------------------------------------------
    const userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: `${namePrefix}-users`,
      selfSignUpEnabled: false,
      signInAliases: { email: true, username: true },
      autoVerify: { email: true },
      standardAttributes: {
        email: { required: true, mutable: false },
        fullname: { required: false, mutable: true },
      },
      passwordPolicy: {
        // 8 chars + 3 categories (digit/upper/lower) is acceptable for
        // demo accounts. Production should bump to ≥12 + symbols.
        minLength: 8,
        requireDigits: true,
        requireSymbols: false,
        requireLowercase: true,
        requireUppercase: true,
      },
      mfa: cognito.Mfa.OPTIONAL,
      mfaSecondFactor: { sms: false, otp: true },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy,
    });
    this.userPool = userPool;

    // Groups for spec § 6.1 personas
    for (const groupName of ['shopper', 'md', 'admin']) {
      new cognito.CfnUserPoolGroup(this, `${groupName.charAt(0).toUpperCase()}${groupName.slice(1)}Group`, {
        userPoolId: userPool.userPoolId,
        groupName,
        description: `${groupName} role for ontology demo`,
      });
    }

    this.userPoolDomain = userPool.addDomain('Domain', {
      cognitoDomain: { domainPrefix: `${projectName}-${envName}-${this.account}` },
    });

    // -------------------------------------------------------------------
    // 2. Lambda@Edge (us-east-1, cross-region via experimental.EdgeFunction)
    //    Cookie auth gate: verifies the Cognito id/access token (RS256
    //    signature against the pool JWKS, iss, aud/client_id, exp/nbf) and
    //    302s to the Hosted UI on miss. The API re-verifies independently
    //    (api/middleware_auth.py) when DEMO_PUBLIC_MODE is off.
    //
    //    Lambda@Edge has no env vars and experimental.EdgeFunction drops
    //    crossRegionReferences, so pool/client IDs are literal strings
    //    baked at synth (CDK tokens here would also form a cycle:
    //    client → distribution → this function). The *Configured outputs
    //    below exist so drift against the real IDs is visible.
    //    @see ADR-0003
    // -------------------------------------------------------------------
    const userPoolIdLiteral = 'ap-northeast-2_RcjIQPFSz';
    const userPoolClientIdLiteral = '1tnhln5rbcpq4t2c7el9lvords';
    const cognitoDomain = `${projectName}-${envName}-${this.account}.auth.${this.region}.amazoncognito.com`;
    const issuer = `https://cognito-idp.${this.region}.amazonaws.com/${userPoolIdLiteral}`;
    // Public paths: only the OAuth round-trip endpoints, Next.js static
    // assets (/_next/static only — /_next/image stays behind auth) and the
    // web health probe. The root path "/" is NOT public, so
    // a cold visit lands on the Hosted UI rather than an un-authed shell.
    // API paths are anchored exactly — a bare prefix like /^\/api\/health/
    // would also let /api/healthXYZ through.
    const edgeFnCode = `
'use strict';
const https = require('https');
const crypto = require('crypto');

const COGNITO_DOMAIN = ${JSON.stringify(cognitoDomain)};
const CLIENT_ID = ${JSON.stringify(userPoolClientIdLiteral)};
const ISSUER = ${JSON.stringify(issuer)};
const JWKS_URI = ISSUER + '/.well-known/jwks.json';

const PUBLIC_PATHS = [
  /^\\/api\\/auth\\/(?:callback|logout)$/,
  /^\\/api\\/health-web$/,
  /^\\/_next\\/static\\//,
  /^\\/favicon/,
];

// JWKS cache per warm instance; 1h TTL matches Cognito key rotation cadence.
let jwksCache = null;
let jwksCacheTime = 0;
const JWKS_TTL_MS = 3600 * 1000;

function readCookie(headers, name) {
  const list = headers['cookie'] || [];
  for (const c of list) {
    for (const part of c.value.split(';')) {
      const [k, ...rest] = part.trim().split('=');
      if (k === name) return rest.join('=');
    }
  }
  return null;
}

function isPublic(uri) { return PUBLIC_PATHS.some(rx => rx.test(uri)); }

function b64urlToBuf(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Buffer.from(s, 'base64');
}

function fetchJwks() {
  return new Promise((resolve, reject) => {
    const req = https.get(JWKS_URI, { timeout: 3000 }, (res) => {
      if (res.statusCode !== 200) return reject(new Error('jwks status ' + res.statusCode));
      let body = '';
      res.on('data', (c) => body += c);
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => { req.destroy(new Error('jwks timeout')); });
    req.on('error', reject);
  });
}

async function getJwks() {
  const now = Date.now();
  if (jwksCache && (now - jwksCacheTime) < JWKS_TTL_MS) return jwksCache;
  const fresh = await fetchJwks();
  jwksCache = fresh;
  jwksCacheTime = now;
  return fresh;
}

async function verifyJwt(token) {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  let header, payload;
  try {
    header = JSON.parse(b64urlToBuf(parts[0]).toString('utf8'));
    payload = JSON.parse(b64urlToBuf(parts[1]).toString('utf8'));
  } catch { return false; }

  // Algorithm pinning: reject 'none' and HS256 spoofing attempts
  if (header.alg !== 'RS256') return false;

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= now) return false;
  if (typeof payload.nbf === 'number' && payload.nbf > now) return false;

  if (payload.iss !== ISSUER) return false;

  // Cognito access tokens carry 'client_id'; id tokens carry 'aud'
  const aud = payload.client_id || payload.aud;
  if (Array.isArray(aud)) {
    if (!aud.includes(CLIENT_ID)) return false;
  } else if (aud !== CLIENT_ID) {
    return false;
  }

  let jwks;
  try { jwks = await getJwks(); } catch { return false; }
  if (!jwks || !Array.isArray(jwks.keys)) return false;
  const jwk = jwks.keys.find((k) => k.kid === header.kid);
  if (!jwk) return false;

  let publicKey;
  try {
    publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  } catch { return false; }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(parts[0] + '.' + parts[1]);
  return verifier.verify(publicKey, b64urlToBuf(parts[2]));
}

exports.handler = async (event) => {
  const request = event.Records[0].cf.request;
  if (isPublic(request.uri)) return request;
  const idToken = readCookie(request.headers, 'id_token');
  const accessToken = readCookie(request.headers, 'access_token');
  const idValid = await verifyJwt(idToken);
  const accessValid = idValid ? false : await verifyJwt(accessToken);
  if (idValid || accessValid) return request;
  const host = (request.headers.host || [{ value: '' }])[0].value;
  const redirectUri = encodeURIComponent('https://' + host + '/api/auth/callback');
  const loginUrl = 'https://' + COGNITO_DOMAIN + '/oauth2/authorize'
    + '?response_type=code&scope=openid+email+profile'
    + '&client_id=' + CLIENT_ID
    + '&redirect_uri=' + redirectUri;
  return {
    status: '302', statusDescription: 'Found',
    headers: { location: [{ key: 'Location', value: loginUrl }] }
  };
};
`.trim();

    const authEdgeFn = new cfExperimental.EdgeFunction(this, 'AuthEdgeFn', {
      // Lambda@Edge refuses create/update on deprecated runtimes (Node 20
      // was deprecated 2026-04-30), so any edge code change needs a live one.
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      timeout: Duration.seconds(5),
      memorySize: 128,
      code: lambda.Code.fromInline(edgeFnCode),
    });

    // -------------------------------------------------------------------
    // 3. CloudFront Distribution
    //    Origin = ALB (HTTP). ALB SG allows only CF managed prefix list (Network).
    //    Caching disabled at default (dynamic app); static assets can override.
    // -------------------------------------------------------------------
    const albOrigin = new origins.LoadBalancerV2Origin(alb, {
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTP_ONLY,
      httpPort: 80,
      readTimeout: Duration.seconds(60),
      keepaliveTimeout: Duration.seconds(60),
      // Shared secret only known to CF and the API. Compensates for the
      // HTTP CF↔ALB plaintext path (spec § 5.3) — API rejects requests
      // without this header. ALB SG already restricts to CF prefix list,
      // so this is layered defense, not the only line.
      // CFN dynamic reference: `{{resolve:secretsmanager:ARN:SecretString}}`
      // is evaluated at deploy time. The literal string in the template is
      // the resolve directive, NOT the secret value — so anyone with
      // GetTemplate access sees only the directive, never the plaintext.
      // (.unsafeUnwrap() inlines the value at synth and was wrong.)
      customHeaders: {
        'X-Origin-Auth-Token': `{{resolve:secretsmanager:${originAuthSecret.secretArn}:SecretString}}`,
      },
    });

    const edgeLambdas: cloudfront.EdgeLambda[] = [{
      functionVersion: authEdgeFn.currentVersion,
      eventType: cloudfront.LambdaEdgeEventType.VIEWER_REQUEST,
    }];

    const distribution = new cloudfront.Distribution(this, 'Distribution', {
      comment: `${namePrefix} ontology demo`,
      defaultBehavior: {
        origin: albOrigin,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
        cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
        originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        edgeLambdas,
      },
      additionalBehaviors: {
        '/api/*': {
          origin: albOrigin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          edgeLambdas,
        },
      },
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200,
      enableLogging: false,
      ...(customDomain && customDomainCertId ? {
        domainNames: [customDomain],
        certificate: acm.Certificate.fromCertificateArn(
          this, 'CustomDomainCert',
          `arn:aws:acm:us-east-1:${this.account}:certificate/${customDomainCertId}`,
        ),
        minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      } : {}),
    });
    this.distribution = distribution;

    const viewerHosts = [distribution.domainName, ...(customDomain ? [customDomain] : [])];

    // -------------------------------------------------------------------
    // 4. Cognito User Pool Client (PKCE OAuth code flow against Hosted UI)
    //    Callback URLs reference distribution.domainName (CDK token resolved at deploy).
    // -------------------------------------------------------------------
    this.userPoolClient = userPool.addClient('AppClient', {
      userPoolClientName: `${namePrefix}-app-client`,
      generateSecret: false,
      // userPassword mirrors the live client (enabled out-of-band for CLI
      // `initiate-auth` testing). Nothing in this repo depends on it —
      // set false to drop USER_PASSWORD_AUTH on the next deploy.
      authFlows: { userSrp: true, userPassword: true },
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
        callbackUrls: viewerHosts.map((h) => `https://${h}/api/auth/callback`),
        logoutUrls: viewerHosts.map((h) => `https://${h}/`),
      },
      preventUserExistenceErrors: true,
      accessTokenValidity: Duration.minutes(60),
      idTokenValidity: Duration.minutes(60),
      refreshTokenValidity: Duration.days(7),
      enableTokenRevocation: true,
    });

    // -------------------------------------------------------------------
    // 5. Tags + Outputs
    // -------------------------------------------------------------------
    Tags.of(this).add('Project', projectName);
    Tags.of(this).add('Environment', envName);
    Tags.of(this).add('Stack', 'edge');
    Tags.of(this).add('ManagedBy', 'cdk');

    new CfnOutput(this, 'DistributionDomainName', {
      value: distribution.domainName,
      exportName: `${namePrefix}-distribution-domain`,
    });
    new CfnOutput(this, 'UserPoolId', {
      value: userPool.userPoolId,
      exportName: `${namePrefix}-user-pool-id`,
    });
    new CfnOutput(this, 'UserPoolClientId', {
      value: this.userPoolClient.userPoolClientId,
      exportName: `${namePrefix}-user-pool-client-id`,
    });
    new CfnOutput(this, 'UserPoolDomain', {
      value: this.userPoolDomain.domainName,
    });
    new CfnOutput(this, 'CognitoHostedUiUrl', {
      value: `https://${this.userPoolDomain.domainName}.auth.${this.region}.amazoncognito.com/oauth2/authorize`,
    });
    // ADR-0003 drift check: the *Configured values must equal UserPoolId /
    // UserPoolClientId above. If the pool is ever recreated, update the
    // literals in the edge function source.
    new CfnOutput(this, 'UserPoolIdConfigured', {
      value: userPoolIdLiteral,
      description: 'User Pool ID baked into Lambda@Edge code — must equal UserPoolId output below',
    });
    new CfnOutput(this, 'ClientIdConfigured', {
      value: userPoolClientIdLiteral,
      description: 'Client ID baked into Lambda@Edge code — must equal UserPoolClientId output below',
    });

    // -------------------------------------------------------------------
    // 6. SSM handoff to ComputeStack (Edge depends on Compute's ALB, so the
    //    API reads these by name instead of a cross-stack reference).
    // -------------------------------------------------------------------
    new ssm.StringParameter(this, 'UserPoolIdParam', {
      parameterName: `/${projectName}/${envName}/cognito/user-pool-id`,
      stringValue: userPool.userPoolId,
      description: 'Cognito User Pool ID — consumed by ComputeStack API env',
    });
    new ssm.StringParameter(this, 'UserPoolClientIdParam', {
      parameterName: `/${projectName}/${envName}/cognito/user-pool-client-id`,
      stringValue: this.userPoolClient.userPoolClientId,
      description: 'Cognito User Pool Client ID — consumed by ComputeStack API env',
    });
    new ssm.StringParameter(this, 'PublicDomainParam', {
      parameterName: `/${projectName}/${envName}/edge/public-domain`,
      stringValue: distribution.domainName,
      description: 'CloudFront distribution domain — consumed by ComputeStack API for OAuth redirect_uri',
    });

    // -------------------------------------------------------------------
    // 7. Infra status page (GET /api/ops/resources)
    //    The API reads this distribution and this user pool. The grants are
    //    here, next to the resources: ComputeStack owns the role but cannot
    //    name them (this stack depends on it). The role is imported by name;
    //    only this policy is attached and nothing else of the role changes.
    //    The API reads the parameter at request time, not at deploy time, so
    //    ComputeStack needs no new parameter to exist before it deploys.
    // -------------------------------------------------------------------
    const distributionIdParam = new ssm.StringParameter(this, 'DistributionIdParam', {
      parameterName: `/${projectName}/${envName}/edge/distribution-id`,
      stringValue: distribution.distributionId,
      description: 'CloudFront distribution id - read by the API infra status page',
    });
    const apiTaskRole = iam.Role.fromRoleName(this, 'ApiTaskRole', `${namePrefix}-ecs-task-role-api`);
    new iam.Policy(this, 'ApiInfraStatusPolicy', {
      roles: [apiTaskRole],
      statements: [
        // GetDistribution on this one, never ListDistributions: a list returns
        // every distribution of the account with its origin headers, other
        // projects' origin tokens included. (This distribution's own token is
        // the secret the role already reads; the API returns none of it.)
        new iam.PolicyStatement({
          sid: 'InfraStatusDistribution',
          actions: ['cloudfront:GetDistribution'],
          resources: [distribution.distributionArn],
        }),
        new iam.PolicyStatement({
          sid: 'InfraStatusUserPool',
          actions: ['cognito-idp:DescribeUserPool'],
          resources: [userPool.userPoolArn],
        }),
        new iam.PolicyStatement({
          sid: 'InfraStatusDistributionIdParam',
          actions: ['ssm:GetParameter'],
          resources: [distributionIdParam.parameterArn],
        }),
      ],
    });
  }
}
