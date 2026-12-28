<script lang='ts'>
  import type { WidgetTarget } from './native'
  import { App as NativeApp } from '@capacitor/app'
  import { i18n } from 'ai-ask-shared/i18n'
  import { onMount, tick } from 'svelte'
  import { AppError, errorText } from './cloud'
  import { NoteWidgets } from './native'
  import { appearance } from './theme.svelte'
  import { loadLanguage, publishWidgets, watchWorkspace } from './widgetBridge'
  import { prepareWidgetAction, syncWidget } from './widgetSync'
  import WidgetTask from './WidgetTask.svelte'
  import { Workspace } from './workspace.svelte'

  const workspace = new Workspace()
  const t = i18n.t
  let target: WidgetTarget | undefined
  let request = $state.raw<WidgetTarget>()
  let sheet = $state<WidgetTask>()
  let error = $state('')
  let syncing = $state(false)
  let retryable = $state(false)
  let pending = Promise.resolve()

  async function prepare() {
    if (!target || syncing)
      return
    error = ''
    retryable = false
    syncing = Boolean(target.owner)
    try {
      let action: WidgetTarget
      try {
        action = await prepareWidgetAction(workspace, target)
      }
      finally {
        // 任务已重排、删除或会话过期时，同样要撤下启动器里的旧内容。
        await publishWidgets(workspace, target.action === 'refresh').catch(() => {
          throw new AppError('android.notes.widgetError')
        })
      }
      if (action.action === 'refresh')
        await NoteWidgets.closeTask({ refreshed: true })
      else
        request = action
    }
    catch (cause) {
      error = errorText(cause, 'android.notes.widgetSyncFailed')
      retryable = !(cause instanceof AppError) || cause.key === 'android.notes.widgetSyncFailed'
    }
    finally {
      syncing = false
    }
  }

  async function close() {
    if (!request || syncing)
      return
    await tick()
    await pending
    if (error || !request)
      return
    const { owner, id } = request
    if (owner && workspace.library.notes.some(note => note.id === id && note.dirty)) {
      // 主程序未启动时也尝试上传刚保存的任务。失败保留本机修改，不能再次执行点击操作。
      syncing = true
      request = undefined
      try {
        await syncWidget(workspace, owner, true)
      }
      catch (cause) {
        error = cause instanceof AppError && cause.key === 'android.sync.sessionExpired'
          ? t(cause.key)
          : t('android.sync.syncFailed')
      }
      finally {
        await publishWidgets(workspace).catch(() => {
          error = t('android.notes.widgetError')
        })
        syncing = false
      }
    }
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
    const loaded = workspace.initialize(true).then(() => Promise.all([loadLanguage(), appearance.load()])).catch(() => {
      error = t('android.loadFailed')
    })
    const action = NoteWidgets.addListener('openNote', async (input) => {
      if (target)
        return
      target = input
      await loaded
      if (!error)
        await prepare()
    })
    return () => {
      void back.then(handle => handle.remove())
      void action.then(handle => handle.remove())
    }
  })

  $effect(() => {
    if (request)
      return watchWorkspace(workspace, () => { error = t('android.loadFailed') })
  })

  $effect(() => {
    if (!request)
      return
    if (request.owner !== (workspace.scope ?? '')) {
      void NoteWidgets.closeTask()
      return
    }
    // 每次回车连续录入也要发布，最终退出前等最后一次组件刷新完成。
    pending = publishWidgets(workspace).catch(() => {
      error = t('android.notes.widgetError')
    })
  })
</script>

{#if error || syncing}
  <div class='widget-status'>
    {#if error}
      <p role='alert'>{error}</p>
      <button type='button' class='secondary' onclick={() => NoteWidgets.closeTask()}>{t('common.close')}</button>
      {#if retryable}
        <button type='button' class='primary' onclick={prepare}>{t('android.retry')}</button>
      {/if}
    {:else}
      <p role='status'>{t('android.sync.syncing')}</p>
    {/if}
  </div>
{:else if request && request.owner === (workspace.scope ?? '')}
  <WidgetTask bind:this={sheet} {request} {workspace} {close} />
{/if}

<style>
  .widget-status {
    position: fixed;
    bottom: max(32px, var(--safe-area-inset-bottom, 0px));
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 12px;
    width: max-content;
    max-width: calc(100% - 32px);
    padding: 14px 18px;
    border-radius: var(--radius-box);
    border: 1px solid var(--line);
    background: var(--surface);
    box-shadow: var(--shadow-panel);
    font-size: 14px;
  }
  p[role='alert'] { width: 100%; color: var(--error); }
</style>
