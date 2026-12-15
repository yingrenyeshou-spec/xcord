// Extract the request URL from an SWR v2 key. Array keys are passed to the fetcher as one value.
export function swrRequestUrl(key: string | readonly unknown[]): string {
  const value = typeof key === "string" ? key : key[0];
  if (typeof value !== "string" || !value.startsWith("/")) {
    throw new Error("SWR key must start with an API path");
  }
  return value;
}
