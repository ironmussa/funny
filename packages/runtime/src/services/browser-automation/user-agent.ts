/**
 * Regular-Chrome user agent for the runner's headless Chromium.
 *
 * Headless Chromium advertises `HeadlessChrome/<version>`, which many sites
 * (Cloudflare among them) treat as a bot signal. We launch with
 * `--user-agent=<value>` built here so every tab and worker reports
 * `Chrome/<major>.0.0.0` instead — the same reduced form real Chrome sends.
 * This is identity normalisation only, not fingerprint spoofing.
 */

/** Linux's token, also the one of any platform not listed. */
const LINUX_PLATFORM_TOKEN = 'X11; Linux x86_64';

const PLATFORM_TOKENS = new Map(
  Object.entries({
    linux: LINUX_PLATFORM_TOKEN,
    darwin: 'Macintosh; Intel Mac OS X 10_15_7',
    win32: 'Windows NT 10.0; Win64; x64',
  }),
);

/** Extract the major version from `chrome --version` output ("Chromium 149.0.7827.0"). */
export function parseChromeMajor(versionOutput: string): number | null {
  const match = /(\d+)\.\d+\.\d+(?:\.\d+)?/.exec(versionOutput);
  return match ? Number.parseInt(match[1], 10) : null;
}

/**
 * Major version of a Windows Chrome / Chromium install, from the entries of the
 * folder holding its `chrome.exe`: Chrome keeps a `158.0.8127.107` folder there,
 * Chrome for Testing (Playwright's Chromium) a `149.0.7827.55.manifest` file.
 * On Windows `chrome.exe --version` prints nothing and opens a browser window,
 * so the version has to be read from disk.
 */
export function chromeMajorFromInstallEntries(entries: readonly string[]): number | null {
  let newest: number | null = null;
  for (const entry of entries) {
    const match = /^(\d+)\.\d+\.\d+\.\d+(?:\.manifest)?$/.exec(entry);
    if (!match) continue;
    const major = Number.parseInt(match[1], 10);
    if (newest === null || major > newest) newest = major;
  }
  return newest;
}

/** Build the reduced user agent real Chrome sends for a major version. */
export function regularChromeUserAgent(major: number, platform: string = process.platform): string {
  const token = PLATFORM_TOKENS.get(platform) ?? LINUX_PLATFORM_TOKEN;
  return `Mozilla/5.0 (${token}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}
