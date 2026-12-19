import type { IcyMetadataEventPayload } from '../typings/sources/http.types.ts'

export const latestIcyMetadata = new WeakMap<object, IcyMetadataEventPayload>()

export function publishIcyMetadata(
  stream: NodeJS.EventEmitter,
  payload: IcyMetadataEventPayload
): void {
  latestIcyMetadata.set(stream, payload)
  stream.emit('icyMetadata', payload)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

export function decodeIcyMetadata(
  payload: Buffer
): IcyMetadataEventPayload | null {
  let value: unknown
  try {
    value = JSON.parse(payload.toString('utf8'))
  } catch {
    return null
  }
  if (!isRecord(value)) return null
  const { icy, metadata, receivedAt } = value
  if (!isRecord(icy) || !isRecord(metadata)) return null
  const { name, description, genre, url, bitrate } = icy
  const { raw, streamTitle, streamUrl, fields } = metadata
  if (
    typeof receivedAt !== 'number' ||
    !Number.isSafeInteger(receivedAt) ||
    !isNullableString(name) ||
    !isNullableString(description) ||
    !isNullableString(genre) ||
    !isNullableString(url) ||
    !isNullableString(bitrate) ||
    typeof raw !== 'string' ||
    !isNullableString(streamTitle) ||
    !isNullableString(streamUrl) ||
    !isRecord(fields) ||
    !Object.values(fields).every((field) => typeof field === 'string')
  )
    return null
  return {
    icy: { name, description, genre, url, bitrate },
    metadata: {
      raw,
      streamTitle,
      streamUrl,
      fields: fields as Record<string, string>
    },
    receivedAt
  }
}
