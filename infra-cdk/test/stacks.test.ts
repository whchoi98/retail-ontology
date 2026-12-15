/**
 * CDK snapshot tests for all six Ontology Retail stacks.
 *
 * Synthesizes the same stack graph as bin/app.ts but with deterministic test
 * context so snapshots are stable across machines. First run generates the
 * .snap files under __snapshots__/; subsequent runs compare and fail on drift.
 *
 * Update workflow: run `npx jest -u` after intentional infrastructure changes
 * and review the snapshot diff in the PR.
 */
import { App, Stack, Tags } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';

import { NetworkStack } from '../lib/network-stack';
import { DataStack } from '../lib/data-stack';
import { AiStack } from '../lib/ai-stack';
import { ComputeStack } from '../lib/compute-stack';
import { EdgeStack } from '../lib/edge-stack';
import { ObservabilityStack } from '../lib/observability-stack';

describe('CDK stack synthesis', () => {
  const projectName = 'ontology-retail';
  const envName = 'test';
  const primaryRegion = 'ap-northeast-2';
  const edgeRegion = 'us-east-1';
  const account = '000000000000';
  const primaryEnv = { account, region: primaryRegion };
  const edgeEnv = { account, region: edgeRegion };
  const stackPrefix = 'OntologyRetail';
  const baseProps = { projectName, envName };
  const customDomain = 'retail-ontology.whchoi.net';
  const customDomainCertId = '00000000-0000-0000-0000-000000000000';

  let network: NetworkStack;
  let data: DataStack;
  let ai: AiStack;
  let compute: ComputeStack;
  let edge: EdgeStack;
  let observability: ObservabilityStack;
  let app: App;

  beforeAll(() => {
    app = new App();

    network = new NetworkStack(app, `${stackPrefix}Network`, {
      ...baseProps,
      env: primaryEnv,
      vpcCidr: '10.20.0.0/16',
      maxAzs: 2,
      natGateways: 1,
      // No importVpcId — fresh VPC for snapshot determinism
    });

    data = new DataStack(app, `${stackPrefix}Data`, {
      ...baseProps,
      env: primaryEnv,
      vpc: network.vpc,
      auroraSg: network.auroraSg,
      neptuneSg: network.neptuneSg,
      vpceSg: network.vpceSg,
    });
    data.addDependency(network);

    ai = new AiStack(app, `${stackPrefix}Ai`, {
      ...baseProps,
      env: primaryEnv,
      rawDocsBucket: data.rawDocsBucket,
      openSearchCollection: data.openSearchCollection,
      openSearchKey: data.openSearchKey,
      s3Key: data.s3Key,
    });
    ai.addDependency(data);

    compute = new ComputeStack(app, `${stackPrefix}Compute`, {
      ...baseProps,
      env: primaryEnv,
      vpc: network.vpc,
      albSg: network.albSg,
      webSg: network.webSg,
      apiSg: network.apiSg,
      auroraSecret: data.auroraSecret,
      neptuneCluster: data.neptuneCluster,
      openSearchCollection: data.openSearchCollection,
      knowledgeBaseId: ai.knowledgeBaseId,
      guardrailId: ai.guardrailId,
      guardrailVersion: ai.guardrailVersion,
      agentCoreMemoryParameterName: ai.agentCoreMemoryParameterName,
      s3Key: data.s3Key,
      auroraKey: data.auroraKey,
      logsKey: data.logsKey,
      rawDocsBucket: data.rawDocsBucket,
      uploadsBucket: data.uploadsBucket,
      syntheticDataBucket: data.syntheticDataBucket,
      originAuthSecret: data.originAuthSecret,
      customDomain,
    });
    compute.addDependency(network);
    compute.addDependency(data);
    compute.addDependency(ai);

    edge = new EdgeStack(app, `${stackPrefix}Edge`, {
      ...baseProps,
      env: primaryEnv,
      edgeEnv,
      alb: compute.alb,
      originAuthSecret: data.originAuthSecret,
      customDomain,
      customDomainCertId,
      crossRegionReferences: true,
    });
    edge.addDependency(compute);

    observability = new ObservabilityStack(app, `${stackPrefix}Observability`, {
      ...baseProps,
      env: primaryEnv,
      cluster: compute.cluster,
      webService: compute.webService,
      apiService: compute.apiService,
      alb: compute.alb,
      monthlyBudgetUsd: 1000,
    });
    observability.addDependency(compute);
    observability.addDependency(data);
    observability.addDependency(ai);

    Tags.of(app).add('Project', projectName);
    Tags.of(app).add('Environment', envName);
    Tags.of(app).add('ManagedBy', 'cdk');
    Tags.of(app).add('Repo', 'ontology-for-retail');
  });

  test('NetworkStack synthesizes', () => {
    const t = Template.fromStack(network);
    // Sanity asserts — fail fast with readable errors before snapshot mismatch
    t.resourceCountIs('AWS::EC2::VPC', 1);
    expect(t.toJSON()).toMatchSnapshot();
  });

  test('DataStack synthesizes', () => {
    const t = Template.fromStack(data);
    expect(t.toJSON()).toMatchSnapshot();
  });

  test('AiStack synthesizes', () => {
    const t = Template.fromStack(ai);
    expect(t.toJSON()).toMatchSnapshot();
  });

  test('ComputeStack synthesizes', () => {
    const t = Template.fromStack(compute);
    t.resourceCountIs('AWS::ECS::Cluster', 1);
    expect(t.toJSON()).toMatchSnapshot();
  });

  test('EdgeStack synthesizes', () => {
    const t = Template.fromStack(edge);
    t.resourceCountIs('AWS::CloudFront::Distribution', 1);
    expect(t.toJSON()).toMatchSnapshot();
  });

  test('ObservabilityStack synthesizes', () => {
    const t = Template.fromStack(observability);
    expect(t.toJSON()).toMatchSnapshot();
  });

  // Contracts with the deployed environment. The snapshots once came from an
  // uncommitted tree, so the committed code silently lost env vars and IAM the
  // live API needed (PUBLIC_DOMAIN is a required env — the API fails to
  // import without it). These pin the load-bearing pieces independently of
  // `jest -u`.
  describe('deployed-state contracts', () => {
    const apiEnvHas = (entry: Record<string, unknown>) =>
      Template.fromStack(compute).hasResourceProperties('AWS::ECS::TaskDefinition', {
        ContainerDefinitions: Match.arrayWith([Match.objectLike({
          Name: 'api',
          Environment: Match.arrayWith([Match.objectLike(entry)]),
        })]),
      });

    test.each([
      'COGNITO_USER_POOL_ID', 'COGNITO_USER_POOL_CLIENT_ID', 'ORIGIN_AUTH_SECRET_ARN', 'AGENTCORE_MEMORY_ID',
    ])('API task env defines %s', (name) => apiEnvHas({ Name: name }));

    test('API task env pins domain, demo mode, origin auth and chat model', () => {
      apiEnvHas({ Name: 'PUBLIC_DOMAIN', Value: customDomain });
      apiEnvHas({ Name: 'DEMO_PUBLIC_MODE', Value: 'true' });
      apiEnvHas({ Name: 'REQUIRE_ORIGIN_AUTH', Value: 'true' });
      apiEnvHas({ Name: 'BEDROCK_CHAT_MODEL_ID', Value: 'global.anthropic.claude-sonnet-5-5' });
      apiEnvHas({ Name: 'BEDROCK_CHAT_MODEL_ID_LITE', Value: 'global.anthropic.claude-haiku-5-5' });
    });

    test.each(['AgentCoreCodeInterpreter', 'OpsGuardrailLogRead', 'BedrockInvokeModels'])(
      'API task role keeps statement %s', (sid) => {
        Template.fromStack(compute).hasResourceProperties('AWS::IAM::Policy', {
          PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Sid: sid })]) },
        });
      });

    // GET /api/ops/resources: one describe call per resource, each granted on
    // this deployment's own resources. A wildcard here would let the page's
    // role read other projects' services and clusters in the account.
    const ecsService = (name: string) =>
      `arn:aws:ecs:ap-northeast-2:000000000000:service/ontology-retail-test-cluster/ontology-retail-test-${name}`;
    const dbCluster = (name: string) =>
      `arn:aws:rds:ap-northeast-2:000000000000:cluster:ontology-retail-test-${name}`;
    test.each([
      ['InfraStatusEcsServices', 'ecs:DescribeServices', [ecsService('api'), ecsService('web')]],
      ['InfraStatusDbClusters', 'rds:DescribeDBClusters', [dbCluster('neptune'), dbCluster('aurora')]],
    ])('API task role reads %s on the named resources only', (sid, action, resources) => {
      Template.fromStack(compute).hasResourceProperties('AWS::IAM::Policy', {
        PolicyDocument: {
          Statement: Match.arrayWith([{ Sid: sid, Effect: 'Allow', Action: action, Resource: resources }]),
        },
      });
    });

    test('API task role reads the search collection by its name and the capacity metric', () => {
      const policy = (statement: Record<string, unknown>) =>
        Template.fromStack(compute).hasResourceProperties('AWS::IAM::Policy', {
          PolicyDocument: { Statement: Match.arrayWith([statement]) },
        });
      // Neither action has a resource type; the collection is a condition key.
      policy({
        Sid: 'InfraStatusSearchCollection', Effect: 'Allow', Action: 'aoss:BatchGetCollection', Resource: '*',
        Condition: { StringEquals: { 'aoss:collection': 'ontology-retail-test-os' } },
      });
      policy({ Sid: 'InfraStatusCapacityMetric', Effect: 'Allow', Action: 'cloudwatch:GetMetricData', Resource: '*' });
    });

    test('EdgeStack grants the API role this distribution, this user pool and the id parameter', () => {
      const t = Template.fromStack(edge);
      t.hasResourceProperties('AWS::SSM::Parameter', { Name: '/ontology-retail/test/edge/distribution-id' });
      const policies = t.findResources('AWS::IAM::Policy', {
        Properties: { Roles: ['ontology-retail-test-ecs-task-role-api'] },
      });
      const [policy] = Object.values(policies) as {
        Properties: { PolicyDocument: { Statement: { Sid: string; Action: string; Resource: unknown }[] } };
      }[];
      expect(Object.keys(policies)).toHaveLength(1);
      const statements = policy.Properties.PolicyDocument.Statement;
      expect(statements.map((s) => [s.Sid, s.Action])).toEqual([
        ['InfraStatusDistribution', 'cloudfront:GetDistribution'],
        ['InfraStatusUserPool', 'cognito-idp:DescribeUserPool'],
        ['InfraStatusDistributionIdParam', 'ssm:GetParameter'],
      ]);
      // Each on one resource of this stack, never '*'.
      for (const s of statements) {
        expect(s.Resource).not.toBe('*');
        expect(JSON.stringify(s.Resource)).toMatch(/Distribution|UserPool/);
      }
    });

    test('no stack lets the API list distributions (a list returns other projects origin headers)', () => {
      for (const stack of [compute, edge]) {
        expect(JSON.stringify(Template.fromStack(stack).toJSON())).not.toContain('cloudfront:List');
      }
    });

    test('CloudTrail stays the L1 BedrockTrail resource (ADR-0002)', () => {
      const resources = Template.fromStack(observability).toJSON().Resources;
      expect(resources.BedrockTrail?.Type).toBe('AWS::CloudTrail::Trail');
    });

    test('Distribution serves the custom domain with a TLS 1.2 policy', () => {
      Template.fromStack(edge).hasResourceProperties('AWS::CloudFront::Distribution', {
        DistributionConfig: Match.objectLike({
          Aliases: [customDomain],
          ViewerCertificate: Match.objectLike({ MinimumProtocolVersion: 'TLSv1.2_2021' }),
        }),
      });
    });

    test('Cognito client allows both viewer hosts for OAuth callbacks', () => {
      Template.fromStack(edge).hasResourceProperties('AWS::Cognito::UserPoolClient', {
        CallbackURLs: Match.arrayWith([`https://${customDomain}/api/auth/callback`]),
      });
    });

    test.each([
      '/ontology-retail/test/cognito/user-pool-id',
      '/ontology-retail/test/cognito/user-pool-client-id',
      '/ontology-retail/test/edge/public-domain',
    ])('EdgeStack publishes SSM parameter %s for ComputeStack', (name) => {
      Template.fromStack(edge).hasResourceProperties('AWS::SSM::Parameter', { Name: name });
    });

    test('Lambda@Edge verifies RS256 signatures on a supported runtime', () => {
      const edgeLambdaStack = app.node.children.find(
        (c): c is Stack => c instanceof Stack && c.node.id.startsWith('edge-lambda-stack'),
      );
      expect(edgeLambdaStack).toBeDefined();
      const fns = Template.fromStack(edgeLambdaStack!).findResources('AWS::Lambda::Function');
      const [fn] = Object.values(fns) as { Properties: { Runtime: string; Code: { ZipFile: string } } }[];
      expect(fn.Properties.Runtime).toBe('nodejs24.x');
      const code = fn.Properties.Code.ZipFile;
      expect(code).toContain("createVerify('RSA-SHA256')");
      expect(code).toContain('payload.iss !== ISSUER');
      // Root path must go through the auth gate (cold visit → Hosted UI).
      expect(code).not.toContain('/^\\/$/');
      expect(code).toContain('/^\\/_next\\/static\\//');
    });
  });
});
