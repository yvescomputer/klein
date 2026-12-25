const IMAGE_PATH = /\.(png|jpe?g|gif|webp)$/i;

/** The image file a tool call that reads files was given, if it was one. */
export function imageInputPath(input: unknown): string | undefined {
  const record = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  const path = typeof input === "string" ? input : [record["file_path"], record["filePath"], record["path"]].find((value) => typeof value === "string" && value !== "");
  return typeof path === "string" && IMAGE_PATH.test(path) ? path : undefined;
}
