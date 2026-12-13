// Vite's "?raw" import gives a file's contents as a string at build time.
// src/widgets.ts uses it to put each built widget's HTML into the Worker.
declare module "*.html?raw" {
  const text: string;
  export default text;
}
