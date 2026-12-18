// Minimal ambient declarations so `tsc --noEmit` can check this package without @types/node installed.
declare module 'node:sqlite' {
  export const DatabaseSync: any
  export function backup(sourceDb: any, path: string, options?: any): Promise<any>
}
declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export const promises: { access(path: string): Promise<void> }
}
declare module 'node:path' {
  export function dirname(path: string): string
}
declare module 'node:buffer' {
  export const Buffer: any
}
interface ErrorConstructor {
  captureStackTrace?(targetObject: object, constructorOpt?: Function): void
}
