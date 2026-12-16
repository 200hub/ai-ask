<script lang='ts'>
  import type { WidgetTarget } from './native'
  import { App as NativeApp } from '@capacitor/app'
  import { i18n } from 'ai-ask-shared/i18n'
  import { onMount, tick } from 'svelte'
  import { NoteWidgets } from './native'
  import { loadLanguage, publishWidgets, watchWorkspace } from './widgetBridge'
  import WidgetTask from './WidgetTask.svelte'
  import { Workspace } from './workspace.svelte'

  const workspace = new Workspace()
  const t = i18n.t
  let request = $state.raw<WidgetTarget>()
  let sheet = $state<WidgetTask>()
  let error = $state('')
  let ready = $state(false)
  let pending = Promise.resolve()

  async function close() {
    await tick()
    await pending
    if (!error)
      await NoteWidgets.closeTask()
  }

  onMount(() => {
    const back = NativeApp.addListener('backButton', () => {
      if (sheet)
        sheet.back()
      else
        void NoteWidgets.closeTask()
    })
    const action = NoteWidgets.addListener('openNote', (target) => {
      request = target
    })
    void workspace.initialize(true).then(loadLanguage).then(() => {
      ready = true
    }).catch(() => {
      error = t('android.loadFailed')
    })
    return () => {
      void back.then(handle => handle.remove())
      void action.then(handle => handle.remove())
    }
  })

  $effect(() => {
    if (ready)
      return watchWorkspace(workspace, () => { error = t('android.loadFailed') })
  })

  $effect(() => {
    if (!ready)
      return
    if (request && request.owner !== (workspace.scope ?? '')) {
      void NoteWidgets.closeTask()
      return
    }
    // 每次回车连续录入也要发布，最终退出前等最后一次组件刷新完成。
    pending = publishWidgets(workspace).catch(() => {
      error = t('android.notes.widgetError')
    })
  })
</script>

{#if error}
  <div class='notice error' role='alert'>
    {error}
    <button type='button' class='secondary' onclick={() => NoteWidgets.closeTask()}>{t('common.close')}</button>
  </div>
{:else if ready && request && request.owner === (workspace.scope ?? '')}
  <WidgetTask bind:this={sheet} {request} {workspace} {close} />
{/if}
