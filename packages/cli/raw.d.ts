// Types for `import text from './file.js?raw'`: the file's contents as a
// string, bundled into the app by pexis dev, check and build (and read the same
// way by Vite and Vitest). Add "@pexis/cli/raw" to compilerOptions.types.
declare module '*?raw' {
  const text: string;
  export default text;
}
