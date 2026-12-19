
declare namespace NodeJS {
  interface Process {
    embedder?: string
  }

  interface ProcessEnv {
    [key: string]: string | undefined
  }
}

declare const nodelink: import('../index.types.ts').NodelinkServer | undefined
