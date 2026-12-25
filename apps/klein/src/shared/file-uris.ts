/** Local paths named by `file://` entries in a text/uri-list. */
export function fileUriPaths(uriList: string): string[] {
  const paths: string[] = [];
  for (const line of uriList.split(/\r?\n/)) {
    const entry = line.trim();
    if (!entry || entry.startsWith("#")) continue;
    try {
      const url = new URL(entry);
      if (url.protocol !== "file:" || (url.host !== "" && url.host !== "localhost")) continue;
      const path = decodeURIComponent(url.pathname);
      // file:///C:/notes.txt names C:/notes.txt.
      paths.push(/^\/[a-zA-Z]:\//.test(path) ? path.slice(1) : path);
    } catch {
      continue;
    }
  }
  return paths;
}
