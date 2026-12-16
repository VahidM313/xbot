// Prints a random 64-character hex string to use as WEBHOOK_SECRET.
// Usage: bun run secret:new
const bytes = crypto.getRandomValues(new Uint8Array(32));
console.log(Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""));
