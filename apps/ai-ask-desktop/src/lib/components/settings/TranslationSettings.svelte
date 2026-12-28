<script lang='ts'>
  import type { TranslationPlatform } from '$lib/types/platform'
  import { i18n } from '$lib/i18n'
  import { appState } from '$lib/stores/app.svelte'
  import { translationStore } from '$lib/stores/translation.svelte'
  import { logger } from '$lib/utils/logger'
  import { Languages } from '@lucide/svelte'
  import { onMount } from 'svelte'

  const t = i18n.t

  onMount(async () => {
    if (translationStore.platforms.length === 0) {
      try {
        await translationStore.init()
      }
      catch (error) {
        logger.error('Failed to load translation platforms', error)
      }
    }
  })

  function formatPlatformNames(platforms: TranslationPlatform[]): string {
    if (platforms.length === 0) {
      return ''
    }

    const locale = i18n.locale.get()
    if (typeof Intl !== 'undefined' && typeof Intl.ListFormat === 'function') {
      try {
        const formatter = new Intl.ListFormat(locale, {
          style: 'long',
          type: 'conjunction',
        })
        return formatter.format(platforms.map(platform => platform.name))
      }
      catch (error) {
        logger.error('Failed to format translator list', error)
      }
    }

    return platforms.map(platform => platform.name).join(', ')
  }

  async function togglePlatform(id: string) {
    try {
      await translationStore.togglePlatform(id)
    }
    catch (error) {
      logger.error('Failed to toggle translation platform', error)
      appState.setError(t('translationSettings.toggleError'))
    }
  }
</script>

<div class='settings-section'>
  <div class='setting-group'>
    <div class='group-header'>
      <h3 class='group-title'>{t('translationSettings.providersTitle')}</h3>
      <p class='group-description'>
        {t('translationSettings.providersDescription')}
      </p>
      <div class='enabled-summary'>
        <span class='enabled-label'>{t('translationSettings.enabledListTitle')}</span>
        {#if translationStore.enabledPlatforms.length > 0}
          <span class='enabled-names'>
            {formatPlatformNames(translationStore.enabledPlatforms)}
          </span>
        {:else}
          <span class='enabled-empty'>{t('translationSettings.enabledListEmpty')}</span>
        {/if}
      </div>
    </div>

    <div class='platform-list'>
      {#if translationStore.platforms.length === 0}
        <p class='empty-message'>{t('translation.noPlatforms')}</p>
      {:else}
        {#each translationStore.platforms as platform (platform.id)}
          <div class='platform-item'>
            <div class='platform-info'>
              <span class='platform-icon' aria-hidden='true'>
                <Languages size={20} />
                {#if platform.icon}
                  <img src={platform.icon} alt='' onload={event => event.currentTarget.classList.add('ready')}
                    onerror={event => event.currentTarget.classList.remove('ready')} />
                {/if}
              </span>
              <div class='platform-details'>
                <div class='platform-name-row'>
                  <span class='platform-name'>{platform.name}</span>
                </div>
                <span class='platform-url'>{platform.url}</span>
                {#if platform.supportLanguages && platform.supportLanguages.length > 0}
                  <span class='languages'>
                    {i18n.format('translationSettings.supportedLanguages', {
                      languages: platform.supportLanguages.slice(0, 4).join(', '),
                    })}
                    {#if platform.supportLanguages.length > 4}
                      {i18n.format('translationSettings.moreLanguages', {
                        count: String(platform.supportLanguages.length - 4),
                      })}
                    {/if}
                  </span>
                {/if}
              </div>
            </div>

            <div class='platform-actions'>
              <label class='toggle-switch'>
                <input
                  type='checkbox'
                  aria-label={platform.name} checked={platform.enabled}
                  onchange={() => togglePlatform(platform.id)}
                />
                <span class='toggle-slider'></span>
              </label>
            </div>
          </div>
        {/each}
      {/if}
    </div>
  </div>

  <div class='info-box'>
    <svg class='info-icon' fill='none' stroke='currentColor' viewBox='0 0 24 24'>
      <path
        stroke-linecap='round'
        stroke-linejoin='round'
        stroke-width='2'
        d='M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z'
      />
    </svg>
    <div class='info-text'>
      <p><strong>{t('translationSettings.tipsTitle')}</strong></p>
      <ul>
        <li>{t('translationSettings.tips.item1')}</li>
        <li>{t('translationSettings.tips.item2')}</li>
        <li>{t('translationSettings.tips.item3')}</li>
      </ul>
    </div>
  </div>
</div>

<style>
    .settings-section { display: grid; gap: 20px; grid-template-columns: minmax(0,1fr); }

    .setting-group { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }

    .group-header {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
    }

    .group-title { font-size: var(--hai-font-size-lg); font-weight: 650; }

    .group-description {
        margin: 0;
        font-size: 0.9rem;
        color: var(--text-secondary);
    }

    .enabled-summary {
        display: flex;
        gap: 0.5rem;
        align-items: baseline;
        flex-wrap: wrap;
        font-size: 0.85rem;
    }

    .enabled-label {
        font-weight: 500;
        color: var(--text-secondary);
    }

    .enabled-names {
        color: var(--text-primary);
    }

    .enabled-empty {
        color: var(--text-tertiary);
    }

    .platform-list { overflow: hidden; background: var(--bg-primary); }

    .platform-item { display: flex; align-items: center; gap: 16px; justify-content: space-between; padding: 14px 18px; }

    .platform-info {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        min-width: 0;
    }

    .platform-icon { flex: none; display: grid; place-items: center; width: 38px; height: 38px; border-radius: 10px; position: relative; background: var(--bg-secondary); color: var(--accent-color); }
    .platform-icon img { position: absolute; inset: 0; width: 100%; height: 100%; padding: 5px; object-fit: contain; border-radius: inherit; background: white; opacity: 0; }
    .platform-icon img:global(.ready) { opacity: 1; }

    .platform-details {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        min-width: 0;
    }

    .platform-name-row {
        display: flex;
        align-items: center;
        gap: 0.5rem;
    }

    .platform-name {
        font-size: 0.95rem;
        font-weight: 600;
        color: var(--text-primary);
    }

    .platform-url {
        font-size: 0.8125rem;
        color: var(--text-secondary);
        word-break: break-all;
    }

    .languages {
        font-size: 0.75rem;
        color: var(--text-tertiary);
    }

    .platform-actions {
        display: flex;
        align-items: center;
        gap: 0.75rem;
    }

    .info-box { display: flex; gap: 12px; padding: 16px; background: var(--accent-soft); border-radius: 12px; }

    .info-icon {
        width: 24px;
        height: 24px;
        color: var(--accent-color);
        flex-shrink: 0;
    }

    .info-text {
        flex: 1;
        font-size: 0.875rem;
        color: var(--text-secondary);
    }

    .info-text p {
        margin: 0 0 0.5rem 0;
        color: var(--text-primary);
    }

    .info-text ul {
        margin: 0;
        padding-left: 1.2rem;
    }

    .info-text li {
        line-height: 1.6;
        margin-bottom: 0.25rem;
    }

    .empty-message {
        margin: 0;
        font-size: 0.9rem;
        color: var(--text-secondary);
    }

    @media (max-width: 768px) {
        .platform-item {
            flex-direction: column;
            align-items: flex-start;
        }

        .platform-actions {
            width: 100%;
            justify-content: space-between;
        }
    }
    .platform-item + .platform-item { border-top: 1px solid var(--border-color); }
    .platform-item:is(:hover,:focus-within) { background: var(--bg-secondary); }
    .platform-item:has(:checked) .platform-name { color: var(--accent-color); }
</style>
