import type {
  ApiNodelinkServer,
  ApiRequest,
  ApiResponse,
  ApiRouteModule
} from '../typings/api/api.types.ts'

interface VersionedApiNodelinkServer extends ApiNodelinkServer {
  version: string
}

function hasVersionField(
  nodelink: ApiNodelinkServer
): nodelink is VersionedApiNodelinkServer {
  return 'version' in nodelink && typeof nodelink.version === 'string'
}

function handler(
  nodelink: ApiNodelinkServer,
  _req: ApiRequest,
  res: ApiResponse
): void {
  if (!hasVersionField(nodelink)) {
    res.writeHead(500, { 'Content-Type': 'text/plain' })
    res.end('unknown')
    return
  }

  res.writeHead(200, { 'Content-Type': 'text/plain' })
  res.end(nodelink.version)
}

const versionRoute: ApiRouteModule = {
  handler
}

export default versionRoute
