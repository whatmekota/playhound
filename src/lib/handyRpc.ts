import type { HandyIncoming, HandyRequest } from './handyProto'
import { decodeMessage, encodeRequest, NO_REPLY_ID } from './handyProto'

/**
 * Requests and answers with a Handy that playhound talks to itself, over
 * Bluetooth (handyBle.ts) or the local network (handyLan.ts): the same
 * messages (handyProto.ts) either way, only what carries them differs.
 *
 * Requests carry an id and their response comes back with it, so each caller
 * gets its own answer even out of order; a live move goes out with the
 * no-reply id and nobody waits for it, as HandyVRC-OSC does.
 */

const TIMEOUT_MS = 5000

export class HandyLinkError extends Error {
  constructor(message: string, readonly code = 0) {
    super(message)
  }
}

/** The link itself failed, not the request: worth another try over a new one. */
export class HandyLinkLost extends HandyLinkError {}

export type HandyResponse = Extract<HandyIncoming, { type: 'response' }>
export type HandyNotification = Extract<HandyIncoming, { type: 'notification' }>

/** What carries the requests, once connected. */
export interface HandyDirectLink {
  /** Send and wait for the answer; a device error rejects. */
  request: (req: HandyRequest, timeoutMs?: number) => Promise<HandyResponse>
  /** Send without waiting for an answer; resolves once written. */
  send: (req: HandyRequest) => Promise<void>
  /** Close the link (no drop is reported). */
  close: () => void
}

export function createHandyRpc(write: (bytes: Uint8Array) => Promise<void>, onNotification: (n: HandyNotification) => void) {
  const pending = new Map<number, { resolve: (r: HandyResponse) => void, reject: (e: Error) => void, timer: ReturnType<typeof setTimeout> }>()
  let nextId = 1

  return {
    /** A message from the device. */
    receive(bytes: Uint8Array) {
      const msg = decodeMessage(bytes)
      if (!msg)
        return
      if (msg.type === 'notification') {
        onNotification(msg)
        return
      }
      const p = pending.get(msg.id)
      if (!p)
        return
      pending.delete(msg.id)
      clearTimeout(p.timer)
      if (msg.error)
        p.reject(new HandyLinkError(msg.error.message || `The Handy answered with error ${msg.error.code}`, msg.error.code))
      else
        p.resolve(msg)
    },
    request(req: HandyRequest, timeoutMs = TIMEOUT_MS): Promise<HandyResponse> {
      const id = nextId
      nextId = nextId >= NO_REPLY_ID - 1 ? 1 : nextId + 1
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new HandyLinkLost('The Handy did not answer in time'))
        }, timeoutMs)
        // Waiting before writing: an answer can come back before the write resolves.
        pending.set(id, { resolve, reject, timer })
        write(encodeRequest(id, req)).catch((e) => {
          if (pending.delete(id)) {
            clearTimeout(timer)
            reject(e)
          }
        })
      })
    },
    send: (req: HandyRequest) => write(encodeRequest(NO_REPLY_ID, req)),
    /** The link is gone: nobody waits any longer. */
    failAll(e: Error) {
      for (const p of pending.values()) {
        clearTimeout(p.timer)
        p.reject(e)
      }
      pending.clear()
    },
  }
}
