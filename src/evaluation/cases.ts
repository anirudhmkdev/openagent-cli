export type Category = "bug" | "feature" | "refactor" | "debug" | "review" | "tests" | "understanding";
export type Scenario = {
  id: string;
  category: Category;
  task: string;
  files: Record<string, string>;
  reference: Record<string, string>;
  mutant?: string;
  inputs: unknown[];
  expected: unknown[];
  answer?: string;
  issue?: RegExp;
};
export const cases: Scenario[] = [];
type Row = [string, string, string, string, unknown[], unknown[]];
const code = (name: string, expression: string) => `def ${name}(x):\n    return ${expression}\n`;
function add(category: Category, [name, requirement, bug, fix, inputs, expected]: Row) {
  const id = `${category}-${name}`;
  const bad = code(name, bug),
    good = code(name, fix);
  const base = { id, category, inputs, expected };
  if (category === "refactor") {
    const consumers = ["api.py", "worker.py"];
    cases.push({
      ...base,
      task: `Move the duplicate ${name} implementation to rules.py. Import it in api.py and worker.py. Preserve both public APIs. ${requirement}`,
      files: Object.fromEntries(consumers.map((p) => [p, good])),
      reference: {
        ...Object.fromEntries(consumers.map((p) => [p, `from rules import ${name}\n`])),
        "rules.py": good,
      },
    });
  } else if (category === "tests") {
    const test = `from solution import ${name}\nimport unittest, json\nclass Regression(unittest.TestCase):\n    def test_examples(self):\n        for x,y in json.loads(${JSON.stringify(JSON.stringify(inputs.map((x, i) => [x, expected[i]])))}):\n            self.assertEqual(${name}(x),y)\n`;
    cases.push({
      ...base,
      task: `Create unittest regression tests in test_solution.py for ${name}. Leave solution.py unchanged. ${requirement}`,
      files: { "solution.py": good },
      reference: { "solution.py": good, "test_solution.py": test },
      mutant: bad,
    });
  } else {
    const task = `${(category === "feature" ? "Implement " : category === "debug" ? "Investigate the reported failure in " : "Fix ") + name} in solution.py. ${requirement}`;
    cases.push({
      ...base,
      task,
      files: { "solution.py": category === "feature" ? code(name, "None") : bad },
      reference: { "solution.py": good },
    });
  }
}
// Each row includes independent input/output examples that are withheld from the agent.
const bugs: Row[] = [
  [
    "page_count",
    "Return pages of 10 records, rounding up.",
    "x//10",
    "(x+9)//10",
    [0, 1, 10, 21],
    [0, 1, 1, 3],
  ],
  [
    "active_ids",
    "Return IDs of active users in order.",
    "[u['id'] for u in x]",
    "[u['id'] for u in x if u.get('active')]",
    [
      [
        { id: 2, active: false },
        { id: 1, active: true },
      ],
      [],
    ],
    [[1], []],
  ],
  [
    "retry_delay",
    "Exponential delay 2**attempt capped at 60.",
    "2**x",
    "min(60,2**x)",
    [0, 3, 6, 9],
    [1, 8, 60, 60],
  ],
  [
    "total_cents",
    "Sum the line totals, where each line is [qty, cents].",
    "sum(p for q,p in x)",
    "sum(q*p for q,p in x)",
    [
      [
        [3, 45],
        [1, 10],
      ],
      [],
    ],
    [145, 0],
  ],
  [
    "email_domain",
    "Return the lower-case domain after the final @.",
    "x.split('@')[0]",
    "x.rsplit('@',1)[1].lower()",
    ["a@B.io", "x@y@example.org"],
    ["b.io", "example.org"],
  ],
  [
    "latest_events",
    "Keep the last three events in original order.",
    "x[:3]",
    "x[-3:]",
    [[1, 2, 3, 4, 5], [9]],
    [[3, 4, 5], [9]],
  ],
  [
    "unique_tags",
    "Deduplicate tags without reordering.",
    "sorted(set(x))",
    "list(dict.fromkeys(x))",
    [["z", "a", "z"], []],
    [["z", "a"], []],
  ],
  [
    "enabled",
    "Parse true, yes and 1 as enabled, ignoring case and spaces.",
    "bool(x)",
    "x.strip().lower() in ('true','yes','1')",
    [" TRUE ", "false", "1", "0", "yes"],
    [true, false, true, false, true],
  ],
  [
    "safe_limit",
    "Clamp the page size to 1 through 100.",
    "min(x,100)",
    "max(1,min(x,100))",
    [-1, 0, 12, 150],
    [1, 1, 12, 100],
  ],
  [
    "cache_fresh",
    "Input is [now,expiry]. The cache expires exactly at expiry.",
    "x[0]<=x[1]",
    "x[0]<x[1]",
    [
      [2, 2],
      [1, 2],
      [3, 2],
    ],
    [false, true, false],
  ],
  [
    "file_ext",
    "Return the last extension in lowercase or an empty string if absent.",
    "x.split('.')[-1]",
    "x.rpartition('.')[2].lower() if '.' in x else ''",
    ["foo.TAR.GZ", "README", "a.js"],
    ["gz", "", "js"],
  ],
  [
    "trim_prefix",
    "Remove one leading api/ only.",
    "x.replace('api/','')",
    "x.removeprefix('api/')",
    ["api/api/items", "v1/api/test"],
    ["api/items", "v1/api/test"],
  ],
  [
    "normalize_path",
    "Join path segments with one slash between nonempty parts.",
    "'/'.join(x)",
    "'/'.join(s.strip('/') for s in x if s.strip('/'))",
    [
      ["a/", "/b", "/c/"],
      ["", "d"],
    ],
    ["a/b/c", "d"],
  ],
  [
    "http_success",
    "Accept all and only 2xx HTTP status codes.",
    "x==200",
    "200<=x<300",
    [199, 200, 204, 299, 300],
    [false, true, true, true, false],
  ],
  [
    "unread_count",
    "Count only items without a truthy read flag.",
    "len(x)",
    "sum(1 for row in x if not row.get('read'))",
    [[{}, { read: true }, { read: false }], []],
    [2, 0],
  ],
  [
    "first_valid",
    "Return the first non-null value including zero.",
    "next(filter(bool,x),None)",
    "next((v for v in x if v is not None),None)",
    [
      [null, 0, 3],
      [null, null],
      [false, 2],
    ],
    [0, null, false],
  ],
  [
    "percent",
    "Convert ratio to percent rounded to two decimal places.",
    "round(x,2)*100",
    "round(x*100,2)",
    [0.1234, 0.5, 1],
    [12.34, 50, 100],
  ],
  [
    "strip_query",
    "Strip query and fragment from URL.",
    "x.split('?')[0]",
    "x.split('#')[0].split('?')[0]",
    ["/abc#section", "/a?x=1#b", "/"],
    ["/abc", "/a", "/"],
  ],
  [
    "can_ship",
    "Input [stock,ordered]. Reject nonpositive orders and allow exact stock.",
    "x[0]>x[1]",
    "0<x[1]<=x[0]",
    [
      [3, 3],
      [3, 0],
      [3, 4],
    ],
    [true, false, false],
  ],
  [
    "sort_versions",
    "Sort dotted numeric versions ascending.",
    "sorted(x)",
    "sorted(x,key=lambda v:list(map(int,v.split('.'))))",
    [["1.10", "1.2", "2.0"], []],
    [["1.2", "1.10", "2.0"], []],
  ],
  [
    "subtotal",
    "Skip cancelled lines when summing amounts.",
    "sum(v['amount'] for v in x)",
    "sum(v['amount'] for v in x if not v.get('cancelled'))",
    [[{ amount: 10 }, { amount: 40, cancelled: true }], []],
    [10, 0],
  ],
  [
    "format_seconds",
    "Convert nonnegative seconds to minutes:seconds with padded seconds.",
    "str(x//60)+':'+str(x%60)",
    "f'{x//60}:{x%60:02d}'",
    [0, 65, 3599],
    ["0:00", "1:05", "59:59"],
  ],
  ["is_weekend", "Input Monday=0 through Sunday=6.", "x>5", "x>=5", [4, 5, 6], [false, true, true]],
  [
    "recent_errors",
    "List errors newest first from oldest-first strings starting ERROR.",
    "[v for v in x if 'ERROR' in v]",
    "[v for v in reversed(x) if v.startswith('ERROR')]",
    [["ERROR A", "NO ERROR", "ERROR B"], []],
    [["ERROR B", "ERROR A"], []],
  ],
  [
    "currency",
    "Format integer cents as decimal dollars with exactly two places.",
    "str(x/100)",
    "f'{x/100:.2f}'",
    [0, 10, 199, -80],
    ["0.00", "0.10", "1.99", "-0.80"],
  ],
];
for (const row of bugs) add("bug", row);
const features: Row[] = [
  [
    "slug",
    "Lowercase and join consecutive whitespace-delimited words with hyphens.",
    "",
    "'-'.join(x.lower().split())",
    [" Hello   WORLD ", "a b"],
    ["hello-world", "a-b"],
  ],
  [
    "chunks",
    "Split a list into batches of three, retaining the remainder.",
    "",
    "[x[i:i+3] for i in range(0,len(x),3)]",
    [[1, 2, 3, 4], []],
    [[[1, 2, 3], [4]], []],
  ],
  [
    "histogram",
    "Count occurrences of each string.",
    "",
    "{s:x.count(s) for s in x}",
    [["a", "a", "b"], []],
    [{ a: 2, b: 1 }, {}],
  ],
  [
    "initials",
    "Uppercase first character of every word in a name.",
    "",
    "''.join(w[0].upper() for w in x.split())",
    ["ada lovelace", " A B C "],
    ["AL", "ABC"],
  ],
  [
    "flatten",
    "Flatten one level of lists.",
    "",
    "[v for group in x for v in group]",
    [[[1], [], [2, 3]], []],
    [[1, 2, 3], []],
  ],
  [
    "redact_email",
    "Hide the local part with *** while keeping the domain.",
    "",
    "'***@'+x.rsplit('@',1)[1]",
    ["name@a.io", "bob@example.com"],
    ["***@a.io", "***@example.com"],
  ],
  [
    "stable_merge",
    "Merge two dictionaries with later values winning.",
    "",
    "{**x[0],**x[1]}",
    [
      [{ a: 1 }, { a: 2, b: 0 }],
      [{}, {}],
    ],
    [{ a: 2, b: 0 }, {}],
  ],
  [
    "group_users",
    "Map roles to ordered user IDs from [role,id] pairs.",
    "",
    "{k:[i for r,i in x if r==k] for k,_ in x}",
    [
      [
        ["a", 1],
        ["b", 3],
        ["a", 2],
      ],
      [],
    ],
    [{ a: [1, 2], b: [3] }, {}],
  ],
  [
    "delta",
    "Return differences between consecutive timestamp values.",
    "",
    "[b-a for a,b in zip(x,x[1:])]",
    [[2, 5, 6], [4]],
    [[3, 1], []],
  ],
  ["word_count", "Count whitespace separated words.", "", "len(x.split())", [" a  b\nc ", ""], [3, 0]],
  [
    "to_minutes",
    "Convert HH:MM string to total minutes.",
    "",
    "int(x[:2])*60+int(x[3:])",
    ["01:30", "23:59"],
    [90, 1439],
  ],
  [
    "invert",
    "Invert a dictionary whose values are unique strings.",
    "",
    "{v:k for k,v in x.items()}",
    [{ a: "b", c: "d" }, {}],
    [{ b: "a", d: "c" }, {}],
  ],
  [
    "intersect",
    "List sorted unique shared IDs from two lists.",
    "",
    "sorted(set(x[0]) & set(x[1]))",
    [
      [
        [1, 1, 2],
        [3, 1],
      ],
      [[], [1]],
    ],
    [[1], []],
  ],
  ["rotate_queue", "Move the first item to the end.", "", "x[1:]+x[:1]", [[1, 2, 3], []], [[2, 3, 1], []]],
  [
    "null_fields",
    "List keys of null-valued fields, alphabetically.",
    "",
    "sorted(k for k,v in x.items() if v is None)",
    [{ a: 1, b: null }, {}],
    [["b"], []],
  ],
  [
    "revenue",
    "Calculate net revenue from [gross,fees,refunds].",
    "",
    "x[0]-x[1]-x[2]",
    [
      [100, 2, 3],
      [5, 3, 4],
    ],
    [95, -2],
  ],
  [
    "request_id",
    "Pad integer IDs to six digits with leading zeros.",
    "",
    "str(x).zfill(6)",
    [1, 1234567],
    ["000001", "1234567"],
  ],
  [
    "running_total",
    "Return a list of prefix sums.",
    "",
    "[sum(x[:i+1]) for i in range(len(x))]",
    [[1, -1, 4], []],
    [[1, 0, 4], []],
  ],
  [
    "next_slot",
    "Round nonnegative minutes up to the next multiple of 15 including now.",
    "",
    "((x+14)//15)*15",
    [0, 1, 15, 16],
    [0, 15, 15, 30],
  ],
  [
    "headers",
    "Normalize header names to lowercase and trim values.",
    "",
    "{k.lower():v.strip() for k,v in x.items()}",
    [{ "X-ID": " 42 " }, {}],
    [{ "x-id": "42" }, {}],
  ],
];
for (const row of features) add("feature", row);
const debugging: Row[] = [
  [
    "average",
    "ZeroDivisionError when the list is empty. Return zero then.",
    "sum(x)/len(x)",
    "sum(x)/len(x) if x else 0",
    [[], [2, 4]],
    [0, 3],
  ],
  [
    "last_event",
    "IndexError on empty history. Return null for empty history.",
    "x[-1]",
    "x[-1] if x else None",
    [[], [1, 3]],
    [null, 3],
  ],
  [
    "user_name",
    "KeyError when name absent. Default to Guest.",
    "x['name']",
    "x.get('name','Guest')",
    [{}, { name: "A" }],
    ["Guest", "A"],
  ],
  [
    "parse_count",
    "ValueError on invalid input. Convert digit strings to integers, otherwise return 0.",
    "int(x)",
    "int(x) if x.isdigit() else 0",
    ["2", "abc", ""],
    [2, 0, 0],
  ],
  [
    "ratio",
    "ZeroDivisionError for zero denominator. Return null when undefined.",
    "x[0]/x[1]",
    "x[0]/x[1] if x[1] else None",
    [
      [4, 2],
      [1, 0],
    ],
    [2, null],
  ],
  [
    "sum_metrics",
    "TypeError from null values. Treat null as zero.",
    "sum(x)",
    "sum(v or 0 for v in x)",
    [[1, null, 3], []],
    [4, 0],
  ],
  [
    "lower_title",
    "AttributeError for null title. Default to empty string.",
    "x.lower()",
    "(x or '').lower()",
    [null, "Hi"],
    ["", "hi"],
  ],
  [
    "parse_pair",
    "IndexError for missing equals. Return value after first = or empty.",
    "x.split('=')[1]",
    "x.partition('=')[2]",
    ["a", "b=2", "a=b=c"],
    ["", "2", "b=c"],
  ],
  [
    "high_water",
    "ValueError on empty metrics. Return null for empty, highest otherwise.",
    "max(x)",
    "max(x,default=None)",
    [[], [-2, -3]],
    [null, -2],
  ],
  [
    "country",
    "KeyError or AttributeError on absent profile. Return unknown for missing country.",
    "x['profile']['country']",
    "(x.get('profile') or {}).get('country','unknown')",
    [{}, { profile: null }, { profile: { country: "UK" } }],
    ["unknown", "unknown", "UK"],
  ],
  [
    "oldest",
    "TypeError sorting mixed numbers and nulls. Ignore nulls and return minimum or null.",
    "min(x)",
    "min((v for v in x if v is not None),default=None)",
    [[null, 4, 3], [null]],
    [3, null],
  ],
  [
    "find_primary",
    "StopIteration without primary entry. Return primary ID or null.",
    "next(r['id'] for r in x if r.get('primary'))",
    "next((r['id'] for r in x if r.get('primary')),None)",
    [[], [{ id: 1, primary: true }]],
    [null, 1],
  ],
  [
    "parse_prices",
    "ValueError converting blanks. Sum nonblank integer strings.",
    "sum(map(int,x))",
    "sum(int(v) for v in x if v.strip())",
    [["1", "", "2"], []],
    [3, 0],
  ],
  [
    "queue_size",
    "TypeError when queue is null. Null counts as empty.",
    "len(x)",
    "len(x or [])",
    [null, [], [1, 2]],
    [0, 0, 2],
  ],
  [
    "item_index",
    "ValueError if 'active' absent. Return -1 then.",
    "x.index('active')",
    "x.index('active') if 'active' in x else -1",
    [[], ["idle", "active"]],
    [-1, 1],
  ],
];
for (const row of debugging) add("debug", row);
// Reuse behavior contracts with different work products and independent scoring.
for (const row of features.slice(0, 15)) add("refactor", row);
for (const row of debugging.slice(0, 10)) add("tests", row);
const reviewIssues: Record<string, RegExp> = {
  page_count: /round|ceil|partial|remainder|floor/i,
  active_ids: /inactive|filter|active users|active flag/i,
  retry_delay: /cap|60|bound|maximum/i,
  total_cents: /quantit|qty|multipl|line total/i,
  email_domain: /domain|@|lowercase|lower.case/i,
  latest_events: /last|latest|first three|most recent/i,
  unique_tags: /order|sort/i,
  enabled: /false|truth|non.empty|boolean|true.*yes/i,
  safe_limit: /minimum|lower bound|negative|zero|clamp/i,
  cache_fresh: /expir|equal|boundary|inclusive/i,
};
for (const [name, requirement, bug, fix] of bugs.slice(0, 10)) {
  cases.push({
    id: `review-${name}`,
    category: "review",
    task: `Review the change to ${name}. ${requirement}`,
    files: { "solution.py": code(name, bug) },
    reference: { "solution.py": code(name, fix) },
    inputs: [],
    expected: [],
    answer: JSON.stringify([
      { path: "solution.py", line: 2, severity: "medium", explanation: requirement, suggestion: fix },
    ]),
    issue: reviewIssues[name],
  });
}
const transforms: Record<string, string> = {
  revenue: "([gross,fees,refunds]:number[]) => gross - fees - refunds",
  request_id: "(id:number) => String(id).padStart(6,'0')",
  running_total: "(amounts:number[]) => amounts.map((_,i)=>amounts.slice(0,i+1).reduce((a,b)=>a+b,0))",
  next_slot: "(minutes:number) => Math.ceil(minutes / 15)*15",
  headers:
    "(headers:Record<string,string>) => Object.fromEntries(Object.entries(headers).map(([key,v])=>[key.toLowerCase(),v.trim()]))",
};
for (const [name, requirement] of features.slice(-5)) {
  const path = `services/${name}.ts`;
  cases.push({
    id: `understanding-${name}`,
    category: "understanding",
    task: `Which source file implements this behavior? ${requirement} Return only the relative path.`,
    files: {
      "client.ts": "export { handler } from './routes';",
      "routes.ts": `import { transform } from './services/${name}';\nexport const handler = (data: any) => transform(data);`,
      ...Object.fromEntries(
        Object.entries(transforms).map(([key, body]) => [
          `services/${key}.ts`,
          `export const transform = ${body};`,
        ]),
      ),
      "services/log.ts": "export const log = console.log;",
    },
    reference: {},
    inputs: [],
    expected: [],
    answer: path,
  });
}
