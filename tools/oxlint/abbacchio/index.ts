/**
 * Oxlint rules for apps that send their telemetry to Abbacchio. They catch, in
 * the code, what makes the data useless once it is stored: metrics with no
 * unit, ids that make one series each, spans that never end, errors logged
 * without the error.
 *
 * Copied into the app by the instrument-with-abbacchio skill. Whether logs are
 * linked to traces, and traces cross processes, cannot be seen in one file:
 * `inventory.ts` checks that on the data that arrived.
 */
import { definePlugin, defineRule, type ESTree } from '@oxlint/plugins';

const METRIC_CALLS = new Set(['metric', 'recordHistogram', 'addMetric', 'addHistogram']);
const SPAN_CALLS = new Set(['startSpan', 'requestSpan']);
const LOG_LEVELS = new Set(['trace', 'debug', 'info', 'warn', 'error', 'fatal']);

/** `threadId`, `user.id`, `request_id`, `commit.sha`, `email`. */
const ONE_SERIES_EACH = /(?:[a-z0-9]Id|(?:^|[._-])(?:id|uuid|sha|email|token))$/;

/** Fine as a constant or once normalized: `path: '/orders/:id'`, `path: routeOf(url)`. */
const ONE_SERIES_EACH_WHEN_RAW = /(?:^|[._-])(?:url|path)$/;

/** `duration_ms`, `size.bytes`, `durationMs`: a measurement, not a label. */
const MEASUREMENT = /(?:[a-z]Ms|[a-z]Bytes|(?:^|[._-])(?:ms|bytes))$/;

function calledName(call: ESTree.CallExpression): string | null {
  const { callee } = call;

  if (callee.type === 'Identifier') return callee.name;

  if (callee.type !== 'MemberExpression' || callee.computed) return null;

  return callee.property.type === 'Identifier' ? callee.property.name : null;
}

/** The level of `log.error(…)`, `this.logger.warn(…)`, or null for any other call. */
function logLevel(call: ESTree.CallExpression): string | null {
  const { callee } = call;
  const level = calledName(call);

  if (callee.type !== 'MemberExpression' || !level || !LOG_LEVELS.has(level)) return null;

  const { object } = callee;

  const owner =
    object.type === 'Identifier'
      ? object.name
      : object.type === 'MemberExpression' && object.property.type === 'Identifier'
        ? object.property.name
        : '';

  return /log(?:ger)?$/i.test(owner) ? level : null;
}

function keyOf(property: ESTree.ObjectExpression['properties'][number]): string | null {
  if (property.type !== 'Property' || property.computed) return null;

  if (property.key.type === 'Identifier') return property.key.name;

  return property.key.type === 'Literal' ? String(property.key.value) : null;
}

/** The options object of a metric call: its first argument, or the one after name and value. */
function metricOptions(call: ESTree.CallExpression) {
  const first = call.arguments[0];

  return first?.type === 'ObjectExpression' ? first : call.arguments[2];
}

/** False for a value written in place or returned by a function, which may have normalized it. */
function isRaw(property: ESTree.ObjectExpression['properties'][number]): boolean {
  return (
    property.type === 'Property' &&
    property.value.type !== 'Literal' &&
    property.value.type !== 'CallExpression'
  );
}

type Visited = ESTree.Node | RegExp | string | number | boolean | bigint | null | undefined;

const isNode = (value: Visited): value is ESTree.Node =>
  typeof value === 'object' && value !== null && 'type' in value;

/** Calls `visit` with every node under `root`. */
function walk(root: ESTree.Node, visit: (node: ESTree.Node) => void): void {
  visit(root);

  for (const [key, value] of Object.entries(root)) {
    if (key === 'parent') continue;

    for (const child of Array.isArray(value) ? value : [value]) {
      if (isNode(child)) walk(child, visit);
    }
  }
}

/** True inside an `if` about the caught error: the branch already says what it was. */
function isChecked(
  call: ESTree.CallExpression,
  clause: ESTree.CatchClause,
  caught: ReadonlySet<string>,
): boolean {
  for (let node: ESTree.Node | null = call; node && node !== clause; node = node.parent) {
    const { parent } = node as ESTree.Node;

    if (parent?.type === 'IfStatement' && parent.consequent === node) {
      if (mentions(parent.test, caught)) return true;
    }
  }

  return false;
}

function mentions(root: ESTree.Node, names: ReadonlySet<string>): boolean {
  let found = false;

  walk(root, (node) => {
    if (node.type === 'Identifier' && names.has(node.name)) found = true;
  });

  return found;
}

const metricNeedsUnit = defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Every metric declares the unit of its value.' },
    messages: {
      unit: 'Declare the `unit` of this metric (`ms`, `By`, `{request}`): without it a duration cannot be told from a count.',
    },
  },
  createOnce(context) {
    return {
      CallExpression(node) {
        if (!METRIC_CALLS.has(calledName(node) ?? '')) return;

        const options = metricOptions(node);

        // Built elsewhere: what it holds cannot be seen here.
        if (options && options.type !== 'ObjectExpression') return;

        const known = options?.properties ?? [];

        if (known.some((p) => p.type === 'SpreadElement' || keyOf(p) === 'unit')) return;

        context.report({ node, messageId: 'unit' });
      },
    };
  },
});

type Property = ESTree.ObjectExpression['properties'][number];

/** The `attributes: { … }` written in a metric call; none when they are built elsewhere. */
function metricAttributes(call: ESTree.CallExpression): Property[] {
  const options = metricOptions(call);

  if (options?.type !== 'ObjectExpression') return [];

  const attributes = options.properties.find((p) => keyOf(p) === 'attributes');

  return attributes?.type === 'Property' && attributes.value.type === 'ObjectExpression'
    ? attributes.value.properties
    : [];
}

function attributeProblem(attribute: Property, key: string): 'id' | 'measurement' | null {
  if (ONE_SERIES_EACH.test(key)) return 'id';

  if (ONE_SERIES_EACH_WHEN_RAW.test(key) && isRaw(attribute)) return 'id';

  return MEASUREMENT.test(key) ? 'measurement' : null;
}

const noUnboundedMetricAttribute = defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Metric attributes take few values: no ids, raw paths or measurements.' },
    messages: {
      id: '`{{key}}` makes one series per value. Put it on a span or a log, or use a template such as `/orders/:id`.',
      measurement:
        '`{{key}}` is a measurement. Send it as its own metric, with its unit, or on a span.',
    },
  },
  createOnce(context) {
    return {
      CallExpression(node) {
        if (!METRIC_CALLS.has(calledName(node) ?? '')) return;

        for (const attribute of metricAttributes(node)) {
          const key = keyOf(attribute);
          const messageId = key && attributeProblem(attribute, key);

          if (messageId) context.report({ node: attribute, messageId, data: { key } });
        }
      },
    };
  },
});

const noValuesInLogMessage = defineRule({
  meta: {
    type: 'suggestion',
    docs: { description: 'A log message is constant; its values are fields.' },
    messages: {
      values:
        'Keep the message constant and pass its values as fields: `log.info("job done", { jobId })`. Equal messages can then be grouped and their fields queried.',
    },
  },
  createOnce(context) {
    return {
      CallExpression(node) {
        if (!logLevel(node)) return;

        const built = node.arguments.find(
          (arg) => arg.type === 'TemplateLiteral' && arg.expressions.length > 0,
        );

        if (built) context.report({ node: built, messageId: 'values' });
      },
    };
  },
});

const logCaughtError = defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'An error logged from a catch includes what was caught.' },
    messages: {
      missing:
        'This log hides the cause: pass the caught error, `log.error("save failed", { error })`.',
    },
  },
  createOnce(context) {
    return {
      CatchClause(node) {
        const caught = new Set<string>();

        if (node.param) {
          walk(node.param, (n) => {
            if (n.type === 'Identifier') caught.add(n.name);
          });
        }

        walk(node.body, (n) => {
          // `const message = String(error)` carries the error on.
          if (n.type === 'VariableDeclarator' && n.init && mentions(n.init, caught)) {
            walk(n.id, (id) => {
              if (id.type === 'Identifier') caught.add(id.name);
            });
          }

          if (n.type !== 'CallExpression') return;

          const level = logLevel(n);

          if (level !== 'error' && level !== 'fatal') return;

          if (!n.arguments.some((arg) => mentions(arg, caught)) && !isChecked(n, node, caught)) {
            context.report({ node: n, messageId: 'missing' });
          }
        });
      },
    };
  },
});

const endStartedSpan = defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'A started span is ended or handed to code that ends it.' },
    messages: {
      never: 'This span never ends, so it is never sent. Call `end()` in a `finally`.',
    },
  },
  createOnce(context) {
    return {
      CallExpression(node) {
        if (!SPAN_CALLS.has(calledName(node) ?? '')) return;

        const { parent } = node;

        if (parent.type === 'ExpressionStatement') {
          context.report({ node, messageId: 'never' });

          return;
        }

        if (parent.type !== 'VariableDeclarator' || parent.id.type !== 'Identifier') return;

        const variable = context.sourceCode.getDeclaredVariables(parent)[0];

        const ends = variable?.references.some(({ identifier, init }) => {
          if (init) return false;

          const use = identifier.parent;

          // `span.end`, or the span itself given to someone else. Reading or
          // setting its other properties does not end it.
          return use.type === 'MemberExpression' && use.object === identifier
            ? use.property.type === 'Identifier' && use.property.name === 'end'
            : true;
        });

        if (variable && !ends) context.report({ node, messageId: 'never' });
      },
    };
  },
});

export default definePlugin({
  meta: { name: 'abbacchio' },
  rules: {
    'end-started-span': endStartedSpan,
    'log-caught-error': logCaughtError,
    'metric-needs-unit': metricNeedsUnit,
    'no-unbounded-metric-attribute': noUnboundedMetricAttribute,
    'no-values-in-log-message': noValuesInLogMessage,
  },
});
