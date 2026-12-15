// The metric form's editable state and its conversion to what the API takes.
// A draft holds every value as text; `inputOf` turns numeric parameter values
// into numbers and drops what is empty.

import {
  splitList, toScalar,
  type Metric, type MetricInput, type MetricParam, type ParamType, type Scalar,
} from '@/lib/definitions-client';

/** `MetricInput.params` and `MetricInput.keywords` list lengths (api/services/metrics.py). */
export const MAX_PARAMS = 8;
export const MAX_KEYWORDS = 12;
/** `metrics.PARAM_VALUE_MAX`: the longest value a parameter takes. The API
 *  checks it when it coerces the value, not as a Pydantic `max_length`. */
export const PARAM_VALUE_MAX = 200;
/** The keyword field is one comma-separated line; the API bounds the list
 *  (12 items), not the text. */
export const KEYWORDS_TEXT_MAX = 300;

export const METRIC_ID = /^[a-z][a-z0-9_]{2,47}$/;
export const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;

export const PARAM_TYPE_KO: Record<ParamType, string> = {
  string: '문자',
  integer: '정수',
  number: '숫자',
};

export interface ParamRow {
  name: string;
  type: ParamType;
  required: boolean;
  def: string;
  example: string;
  description: string;
}

export interface Draft {
  id: string;
  name: string;
  description: string;
  unit: string;
  keywords: string;
  cypher: string;
  params: ParamRow[];
}

export const EMPTY_DRAFT: Draft = {
  id: '', name: '', description: '', unit: '', keywords: '', cypher: '', params: [],
};

export const EMPTY_PARAM: ParamRow = {
  name: '', type: 'string', required: true, def: '', example: '', description: '',
};

export function scalarText(v: Scalar | null | undefined): string {
  return v === null || v === undefined ? '' : String(v);
}

export function draftOf(doc: Metric): Draft {
  return {
    id: doc.id,
    name: doc.name,
    description: doc.description ?? '',
    unit: doc.unit ?? '',
    keywords: (doc.keywords ?? []).join(', '),
    cypher: doc.cypher,
    params: (doc.params ?? []).map((p) => ({
      name: p.name,
      type: p.type,
      required: p.required,
      def: scalarText(p.default),
      example: scalarText(p.example),
      description: p.description ?? '',
    })),
  };
}

/** A number where the parameter is numeric and the text reads as one, the text
 *  otherwise (the API says what does not fit), null when empty. */
function typed(value: string, type: ParamType): Scalar | null {
  return value.trim() === '' ? null : toScalar(value, type !== 'string');
}

export function inputOf(d: Draft): MetricInput {
  return {
    name: d.name.trim(),
    description: d.description.trim(),
    unit: d.unit.trim(),
    cypher: d.cypher,
    keywords: splitList(d.keywords, MAX_KEYWORDS),
    params: d.params.map<MetricParam>((p) => ({
      name: p.name.trim(),
      type: p.type,
      required: p.required,
      default: typed(p.def, p.type),
      example: typed(p.example, p.type),
      description: p.description.trim(),
    })),
  };
}

/** What the form can tell is wrong before asking the API, in Korean. The API
 *  reports the same fields as Pydantic errors, in English. */
export function localProblems(d: Draft, isNew: boolean): string[] {
  const out: string[] = [];
  if (isNew && !METRIC_ID.test(d.id.trim())) {
    out.push('id는 소문자로 시작하고 소문자, 숫자, 밑줄만 써서 3자 이상 48자 이하로 적습니다');
  }
  if (!d.name.trim()) out.push('이름을 입력하세요');
  if (!d.cypher.trim()) out.push('Cypher를 입력하세요');
  d.params.forEach((p, i) => {
    if (!PARAM_NAME.test(p.name.trim())) {
      out.push(
        `매개변수 ${i + 1}의 이름은 영문자나 밑줄로 시작하고 영문자, 숫자, 밑줄만 씁니다${p.name.trim() ? ` (${p.name.trim()})` : ''}`,
      );
    }
  });
  return out;
}
