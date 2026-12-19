export default async function (nodelink: any, _config: any, context: any) {
  const logger = (msg: any, level = 'info') =>
    nodelink.logger(level, `Plugin:${context.pluginName}`, msg)

  logger(`Initializing in ${context.type.toUpperCase()} mode.`)

  if (context.type === 'master') {
    logger('Running Master setup...')

    nodelink.registerRoute(
      'GET',
      '/v4/sample/status',
      (_nodelink: any, req: any, res: any, sendResponse: any) => {
        sendResponse(
          req,
          res,
          {
            status: 'ok',
            message: 'Hello from NodeLink Sample Plugin!',
            version: context.meta.version
          },
          200
        )
      }
    )

    nodelink.registerRoute(
      'POST',
      '/v4/sample/create-test-player',
      async (nodelink: any, req: any, res: any, sendResponse: any) => {
        try {
          const body = req.body || {}
          const sessionId = body.sessionId || 'test-session'
          const guildId = body.guildId || '11111111111111111'
          const voice = body.voice || null
          const payload = {
            sessionId,
            guildId,
            userId: body.userId || 'test-user',
            voice
          }
          const worker = nodelink.workerManager.getBestWorker()
          if (!worker)
            return sendResponse(req, res, { error: 'No worker available' }, 500)
          const result = await nodelink.workerManager.execute(
            worker,
            'createPlayer',
            payload
          )
          sendResponse(req, res, { result }, 200)
        } catch (e: any) {
          sendResponse(req, res, { error: e.message }, 500)
        }
      }
    )

    nodelink.registerRoute(
      'POST',
      '/v4/sample/play-mysource',
      async (nodelink: any, req: any, res: any, sendResponse: any) => {
        try {
          const body = req.body || {}
          const sessionId = body.sessionId || 'test-session'
          const guildId = body.guildId || '11111111111111111'
          const worker = nodelink.workerManager.getBestWorker()
          if (!worker)
            return sendResponse(req, res, { error: 'No worker available' }, 500)

          await nodelink.workerManager.execute(worker, 'createPlayer', {
            sessionId,
            guildId,
            userId: body.userId || 'test-user'
          })

          const load = await nodelink.workerManager.execute(
            worker,
            'loadTracks',
            { identifier: 'mysource:dummy' }
          )

          if (
            !load ||
            load.loadType === 'empty' ||
            (load.data && (!load.data.tracks || load.data.tracks.length === 0))
          ) {
            return sendResponse(req, res, { load }, 200)
          }

          const track = load.data.tracks[0]

          const playRes = await nodelink.workerManager.execute(
            worker,
            'playerCommand',
            {
              sessionId,
              guildId,
              command: 'play',
              args: [{ info: track }]
            }
          )

          sendResponse(req, res, { load, play: playRes }, 200)
        } catch (e: any) {
          sendResponse(req, res, { error: e.message }, 500)
        }
      }
    )

    nodelink.registerPlayerInterceptor(
      async (action: any, guildId: any, args: any) => {

        if (action === 'play') {
          const track = args[0]
          if (track?.info?.title?.includes('Forbidden Song')) {
            logger(
              `Blocked playback of forbidden song for guild ${guildId}`,
              'warn'
            )
            return { error: 'This song is forbidden by plugin.' } // Returns this to the caller immediately
          }
        }
        return null // Continue execution
      }
    )
  }

  if (context.type === 'worker') {
    logger('Running Worker setup...')

    class MyCustomSource {
      nodelink: any
      sourceName: string
      searchTerms: string[]

      constructor(nodelink: any) {
        this.nodelink = nodelink
        this.sourceName = 'mysource'
        this.searchTerms = ['mysource']
      }
      async search(_query: any) {
        return { loadType: 'empty', data: {} }
      }
      async resolve(_url: any) {
        return { loadType: 'empty', data: {} }
      }
      async getTrackUrl(_trackInfo: any) {
        return { exception: { message: 'Not implemented', severity: 'fault' } }
      }
    }
    const mySrc = new MyCustomSource(nodelink)
    nodelink.registerSource('mysource', mySrc)
    try {
      nodelink.sources.searchTermMap.set('mysource', 'mysource')
    } catch (_e) {
      if (nodelink.sources?.searchTermMap) {
        nodelink.sources.searchTermMap.set('mysource', 'mysource')
      }
    }

    class SimpleGainFilter {
      gain: number
      constructor() {
        this.gain = 1.0
      }
      update(config: any) {
        if (config.simpleGain) this.gain = config.simpleGain
      }
      process(chunk: any) {
        return chunk
      }
    }
    nodelink.registerFilter('simpleGain', new SimpleGainFilter())

    const { Transform } = await import('node:stream')
    nodelink.registerAudioInterceptor(() => {
      return new Transform({
        transform(chunk, _encoding, callback) {
          callback(null, chunk)
        }
      })
    })

    nodelink.registerWorkerInterceptor(async (type: any, _payload: any) => {

      if (type === 'destroyPlayer') {
      }

      return false // Return true to block the command
    })
  }
}
