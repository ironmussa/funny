// Reads this repository's GitHub for the automations' checks, with gh and the
// sign-in it keeps for the member: a check's environment has no token.
//
// Everything here only reads. Throws when gh is missing, is not signed in or gets
// an error: that is not "there is none".

const PARALLEL_CALLS = 12;

async function gh(args: string[]): Promise<string> {
  const run = Bun.spawn(['gh', ...args], {
    // Without it Bun looks for gh in the PATH the process started with.
    env: process.env,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [output, error] = await Promise.all([
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
  ]);
  const status = await run.exited;
  if (status !== 0)
    throw new Error(`gh ${args[0]} exited ${status}: ${error.trim().slice(0, 300)}`);
  return output;
}

/** The answer of `GET /repos/<this repository>/<path>` as text. */
export const repoText = (path: string) => gh(['api', `repos/{owner}/{repo}/${path}`]);

/** Every page of a list of `GET /repos/<this repository>/<path>`; `Page` is one of them. */
export async function repoPages<Page>(path: string): Promise<Page[]> {
  return JSON.parse(await gh(['api', '--paginate', '--slurp', `repos/{owner}/{repo}/${path}`]));
}

/** What gh says of a run that kept no artifact, or none with that name. */
const NO_ARTIFACT = /no artifact matches any|no valid artifacts found/;

/**
 * Put the artifacts of a workflow's run whose name matches `pattern` in `folder`, each in
 * its own. A run that has none leaves it empty; any other failure throws.
 */
export async function downloadArtifacts(
  runId: number,
  pattern: string,
  folder: string,
): Promise<void> {
  try {
    await gh(['run', 'download', String(runId), '--pattern', pattern, '--dir', folder]);
  } catch (error) {
    if (!NO_ARTIFACT.test(String(error))) throw error;
  }
}

interface Connection<Node> {
  nodes: Node[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

/**
 * Every node of a list of this repository. `selection` is the list with its
 * fields, takes `after: $endCursor` and is named `list`.
 */
export async function repoNodes<Node>(selection: string): Promise<Node[]> {
  const query = `query($owner: String!, $repo: String!, $endCursor: String) {
    repository(owner: $owner, name: $repo) { ${selection} } }`;
  const output = await gh([
    ...['api', 'graphql', '--paginate', '--slurp'],
    ...['-F', 'owner={owner}', '-F', 'repo={repo}', '-f', `query=${query}`],
  ]);
  const pages: { data: { repository: { list: Connection<Node> } } }[] = JSON.parse(output);
  return pages.flatMap(({ data }) => data.repository.list.nodes);
}

/** `read` for each item, a few at a time, in the order of the items. */
export async function readEach<Item, Answer>(
  items: readonly Item[],
  read: (item: Item) => Promise<Answer>,
): Promise<Answer[]> {
  const answers: Answer[] = [];
  const waiting = items.entries();
  // Each one takes the next item as it ends its own: a slow answer holds up only itself.
  await Promise.all(
    Array.from({ length: PARALLEL_CALLS }, async () => {
      for (const [at, item] of waiting) answers[at] = await read(item);
    }),
  );
  return answers;
}

/** Who may write to the repository; anybody else's text does not go to an agent. */
const WRITERS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

export interface Author {
  authorAssociation: string;
  /** `type` is GraphQL's `__typename`, asked for as `type: __typename`. */
  author: { type: string } | null;
}

/** Whether the text is by someone with write access, or by an app installed on the repository. */
export const isTrusted = ({ authorAssociation, author }: Author) =>
  WRITERS.has(authorAssociation) || author?.type === 'Bot';
