import type { Plugin } from '@opencode/plugin/tui'
import { createSignal, createEffect, onCleanup, Show } from 'solid-js'

import { requireHost } from './compat.ts'
import { rpc } from './rpc.ts'

export default {
  id: rpc.id,
  setup(ctx) {
    requireHost(ctx.app.version)
    const api = ctx.client.rpc(rpc)
    return ctx.ui.slot({
      append: 'session.composer.top',
      render(props) {
        const [message, set] = createSignal('')
        createEffect(() => {
          const id = props.sessionID
          let version = 0
          const sync = async () => {
            const request = ++version
            const status = await api.status(id, { location: ctx.location }).catch(() => '')
            if (version === request) {
              set(String(status))
            }
          }
          const off = api.events.on('changed', (event) => {
            if (event.data.sessionID === id) {
              void sync()
            }
          })
          void sync()
          onCleanup(() => {
            version++
            off()
          })
        })
        return (
          <Show when={message()}>
            <text>{message()}</text>
          </Show>
        )
      },
    })
  },
} satisfies Plugin.Definition
