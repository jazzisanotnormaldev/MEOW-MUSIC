export function splitWorkerExecArgv() {
  const args = process.execArgv
  const index = args.findIndex(
    (arg) => arg === process.argv[0] && arg !== process.execPath
  )
  const end = index < 0 ? args.length : index
  return { nodeArgs: args.slice(0, end), launcherArgs: args.slice(end) }
}
