// Vite's "?raw" import gives a file's contents as a string at build time.
// test/tenancy/coverage-guard.test.ts uses it to read other test files'
// source inside the Workers runtime, which has no file system to read from.
declare module "*.ts?raw" {
  const text: string;
  export default text;
}
