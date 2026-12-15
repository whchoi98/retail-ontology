// Length limits the API enforces on free-text input (Pydantic `Field(max_length=…)`).
// The forms set them as `maxLength`, so an over-long value never leaves the browser
// and comes back as a raw 422. `tests/test_web_input_limits.py` fails when a value
// here and its API field drift apart.

/** `ChatRequest.message` — api/routers/chat.py. Also the logistics helper panel. */
export const CHAT_MESSAGE_MAX = 4000;
/** `SearchRequest.q` — api/routers/search.py. */
export const SEARCH_QUERY_MAX = 500;
/** `InsightsRequest.q` — api/routers/insights.py. */
export const INSIGHTS_QUESTION_MAX = 500;
/** `SafetyCheckRequest.q` — api/routers/safety.py. */
export const SAFETY_QUERY_MAX = 400;
/** `PriceCompareRequest.q` — api/routers/price.py. */
export const PRICE_QUERY_MAX = 500;

// Definition pages. The models are in api/services/{metrics,cq}.py and
// api/routers/cq.py.

/** `MetricCreate.id`. */
export const METRIC_ID_MAX = 48;
/** `MetricInput.name`. */
export const METRIC_NAME_MAX = 80;
/** `MetricInput.description`. */
export const METRIC_DESCRIPTION_MAX = 500;
/** `MetricInput.unit`. */
export const METRIC_UNIT_MAX = 40;
/** `MetricInput.cypher`. */
export const METRIC_CYPHER_MAX = 4000;
/** `MetricParam.name`. */
export const METRIC_PARAM_NAME_MAX = 40;
/** `MetricParam.description`. */
export const METRIC_PARAM_DESCRIPTION_MAX = 200;
/** `CqInput.question`, also the question sent to `POST /cq/suggest`. */
export const CQ_QUESTION_MAX = 500;
/** `CqInput.cypher`. */
export const CQ_CYPHER_MAX = 4000;
/** `Expectation.text`. */
export const CQ_EXPECT_TEXT_MAX = 200;
/** `CommentRequest.text`. */
export const CQ_COMMENT_MAX = 1000;
/** `StatusRequest.note`. */
export const CQ_STATUS_NOTE_MAX = 300;
