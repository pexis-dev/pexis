// lib/ holds logic and data that work without a page: actions and pages both use it.
export function greeting(name: string): string {
  return `Hello, ${name.trim()}!`;
}
