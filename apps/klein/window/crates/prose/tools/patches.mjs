export const patches = [
  { name: "edit", patch: `diff --git a/src/lib/fetch.ts b/src/lib/fetch.ts
index 1111111..2222222 100644
--- a/src/lib/fetch.ts
+++ b/src/lib/fetch.ts
@@ -1,6 +1,7 @@ export function fetchJson
 import { init } from "./init";
-const retries = 1;
+const retries = 3;
+const base = 250;
 
 export async function fetchJson(url: string) {
   return await fetch(url, init);
@@ -40,3 +41,3 @@
 a
-b
+	b, and a line that is so long that it goes beyond the right edge of the box it is in and has to be scrolled to be read to its end
 c
\\ No newline at end of file
` },
  { name: "mode", patch: "diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n" },
  { name: "mode-and-text", patch: "diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n--- a/run.sh\n+++ b/run.sh\n@@ -1 +1 @@\n-a\n+b\n" },
];
