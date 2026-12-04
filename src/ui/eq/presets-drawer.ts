// Presets & AutoEQ drawer and output-device binding.
//   Apple Music presets   the 22 built-in curves (plus Late Night's compressor)
//   Saved presets         custom presets stored in IndexedDB
//   Equalizer APO         .txt import and export
//   AutoEQ                search and load bundled profiles (lazy, service-worker cached)
//   Bindings              Per-Song > Specific Output Device > Generic Output Category, auto-applied
import type { Player } from '../../audio/player';
import { classifyOutput, deviceKeyFor, OUTPUT_CATEGORIES, resolveBinding, type OutputCategory } from '../../audio/routing';
import { parseApo, exportApo } from '../../eq/apo';
import { fetchIndex, fetchProfile, profileToBands, type AutoEqIndex, type AutoEqIndexEntry } from '../../eq/autoeq';
import { bindingKey, type BindingScope, type EqPreset, type PresetBinding } from '../../eq/types';
import { APPLE_PRESETS, applePresetBands, applePresetById, type ApplePreset } from '../../dsp/apple-presets';
import type { BandSpec } from '../../dsp/bands';
import type { CompressorSettings, ChainState } from '../../worklets/state';
import { deletePreset, deleteBinding, listBindings, listPresets, putBinding, putPreset } from '../../persistence/repos';
import { el, messageOf } from '../dom';

export const APPLE_PRESET_PREFIX = 'apple:';

export interface PresetPatch {
  bands: BandSpec[];
  preampDb: number;
  compressor?: Partial<CompressorSettings> & { enabled: true };
}

export function presetPatchFromApple(preset: ApplePreset): PresetPatch {
  return {
    bands: applePresetBands(preset),
    preampDb: 0,
    compressor: preset.compressor,
  };
}

export function presetPatchFromSaved(preset: EqPreset): PresetPatch {
  return { bands: preset.bands.map((band) => ({ ...band })), preampDb: preset.preampDb };
}

// Resolves a binding's preset id to its patch. Apple presets use the "apple:" prefix.
export function patchForId(id: string, saved: readonly EqPreset[]): PresetPatch | null {
  if (id.startsWith(APPLE_PRESET_PREFIX)) {
    const preset = applePresetById(id.slice(APPLE_PRESET_PREFIX.length));
    return preset ? presetPatchFromApple(preset) : null;
  }
  const match = saved.find((preset) => preset.id === id);
  return match ? presetPatchFromSaved(match) : null;
}

// Builds the chain update for a preset. The EQ is switched on and set to parametric, and the
// compressor keeps its other settings. Only the fields a preset defines are changed.
export function chainPatchFor(patch: PresetPatch, current: ChainState): Partial<ChainState> {
  const next: Partial<ChainState> = {
    bands: patch.bands,
    preampDb: patch.preampDb,
    eqEnabled: true,
    eqMode: 'parametric',
  };
  if (patch.compressor) {
    next.compressor = { ...current.compressor, ...patch.compressor };
  }
  return next;
}

function presetList(saved: readonly EqPreset[]): Array<{ id: string; name: string }> {
  return [
    ...APPLE_PRESETS.map((preset) => ({ id: `${APPLE_PRESET_PREFIX}${preset.id}`, name: preset.name })),
    ...saved.map((preset) => ({ id: preset.id, name: preset.name })),
  ];
}

// Applies the binding that matches the current track or output. Re-applies only when the matching
// binding changes, so a manual EQ tweak on the same track is not overwritten on every update.
export function startBindingAutoApply(db: IDBDatabase, player: Player): { refresh(): Promise<void>; dispose(): void } {
  let bindings: PresetBinding[] = [];
  let saved: EqPreset[] = [];
  let lastKey = '';
  let disposed = false;

  const apply = (): void => {
    if (disposed) return;
    const snapshot = player.snapshot();
    const track = snapshot.track;
    if (!track) return;
    const deviceKey = deviceKeyFor(snapshot.outputId, '');
    const category: OutputCategory = classifyOutput('');
    const binding = resolveBinding(bindings, { trackId: track.id, deviceKey, category });
    const key = `${track.id}|${deviceKey}|${binding?.key ?? ''}`;
    if (key === lastKey) return;
    lastKey = key;
    if (!binding) return;
    const patch = patchForId(binding.presetId, saved);
    if (!patch) return;
    player.updateChain(chainPatchFor(patch, player.snapshot().chain));
  };

  const unsubscribe = player.subscribe(apply);

  return {
    async refresh(): Promise<void> {
      bindings = await listBindings(db);
      saved = await listPresets(db);
      lastKey = '';
      apply();
    },
    dispose(): void {
      disposed = true;
      unsubscribe();
    },
  };
}

export interface PresetsDrawerOptions {
  db: IDBDatabase;
  player: Player;
  onAutoApply: { refresh(): Promise<void> };
}

export interface PresetsDrawer {
  element: HTMLElement;
  open(): void;
  close(): void;
  readonly isOpen: boolean;
  dispose(): void;
}

function section(title: string, testId: string): { element: HTMLElement; body: HTMLElement } {
  const element = el('section', 'drawer-section');
  element.setAttribute('data-testid', testId);
  const heading = el('h3', 'drawer-heading', title);
  const body = el('div', 'drawer-body');
  element.append(heading, body);
  return { element, body };
}

function button(label: string, testId?: string): HTMLButtonElement {
  const node = el('button', 'eq-toggle', label);
  node.type = 'button';
  if (testId) node.setAttribute('data-testid', testId);
  return node;
}

export function mountPresetsDrawer(root: HTMLElement, options: PresetsDrawerOptions): PresetsDrawer {
  const { db, player } = options;
  const element = el('section', 'presets-drawer');
  element.setAttribute('data-testid', 'presets-drawer');
  element.setAttribute('aria-label', 'Presets and AutoEQ');
  element.hidden = true;

  const header = el('header', 'drawer-header');
  const title = el('h2', 'eq-title', 'Presets & AutoEQ');
  const closeButton = button('Close', 'presets-close');
  closeButton.setAttribute('aria-label', 'Close presets');
  header.append(title, closeButton);

  const status = el('p', 'drawer-status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');

  let saved: EqPreset[] = [];
  let bindings: PresetBinding[] = [];
  let isOpen = false;

  const notify = (message: string, tone: 'info' | 'error' = 'info'): void => {
    status.textContent = message;
    status.dataset.tone = tone;
  };

  const reloadAll = async (): Promise<void> => {
    saved = await listPresets(db);
    bindings = await listBindings(db);
    renderApple();
    renderSaved();
    renderBindingForm();
    renderBindingList();
    await options.onAutoApply.refresh();
  };

  // ---- Apple presets ----
  const appleSection = section('Apple Music presets', 'apple-presets');
  const renderApple = (): void => {
    appleSection.body.replaceChildren(
      ...APPLE_PRESETS.map((preset) => {
        const node = button(preset.name, `apple-preset-${preset.id}`);
        node.title = preset.note;
        node.addEventListener('click', () => applyPatch(presetPatchFromApple(preset), `${preset.name} applied.`));
        return node;
      }),
    );
  };

  // ---- Saved presets ----
  const savedSection = section('Saved presets', 'saved-presets');
  const savedName = el('input', 'drawer-input');
  savedName.type = 'text';
  savedName.placeholder = 'Preset name';
  savedName.setAttribute('aria-label', 'Preset name');
  savedName.setAttribute('data-testid', 'save-name');
  const saveButton = button('Save current EQ', 'save-preset');
  const savedRow = el('div', 'drawer-row');
  savedRow.append(savedName, saveButton);
  const savedList = el('ul', 'drawer-list');
  savedSection.body.append(savedRow, savedList);

  saveButton.addEventListener('click', async () => {
    const name = savedName.value.trim();
    if (name === '') {
      notify('Enter a name for the preset.', 'error');
      return;
    }
    const chain = player.snapshot().chain;
    const now = Date.now();
    const preset: EqPreset = {
      id: typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `p${now.toString(36)}${Math.random().toString(36).slice(2)}`,
      name,
      source: 'custom',
      preampDb: chain.preampDb,
      bands: chain.bands.map((band) => ({ ...band })),
      createdAt: now,
      updatedAt: now,
    };
    try {
      await putPreset(db, preset);
      savedName.value = '';
      notify(`Saved “${name}”.`);
      await reloadAll();
    } catch (error) {
      notify(messageOf(error), 'error');
    }
  });

  const renderSaved = (): void => {
    savedList.replaceChildren(
      ...saved.map((preset) => {
        const item = el('li', 'drawer-item');
        item.setAttribute('data-testid', 'saved-preset');
        const apply = button(preset.name);
        apply.addEventListener('click', () => applyPatch(presetPatchFromSaved(preset), `${preset.name} applied.`));
        const remove = button('Delete');
        remove.setAttribute('aria-label', `Delete ${preset.name}`);
        remove.addEventListener('click', async () => {
          try {
            await deletePreset(db, preset.id);
            notify(`Deleted “${preset.name}”.`);
            await reloadAll();
          } catch (error) {
            notify(messageOf(error), 'error');
          }
        });
        item.append(apply, remove);
        return item;
      }),
    );
    if (saved.length === 0) savedList.replaceChildren(el('li', 'drawer-empty', 'No saved presets yet.'));
  };

  // ---- Equalizer APO ----
  const apoSection = section('Equalizer APO', 'apo-section');
  const apoInput = el('input', 'drawer-input');
  apoInput.type = 'file';
  apoInput.accept = '.txt,text/plain';
  apoInput.setAttribute('aria-label', 'Import an Equalizer APO file');
  apoInput.setAttribute('data-testid', 'apo-import');
  const apoPreview = el('div', 'drawer-preview');
  const exportButton = button('Export .txt', 'apo-export');
  apoSection.body.append(apoInput, apoPreview, exportButton);

  let pendingApo: { name: string; preampDb: number; bands: BandSpec[] } | null = null;

  apoInput.addEventListener('change', async () => {
    const file = apoInput.files?.[0];
    apoInput.value = '';
    if (!file) return;
    try {
      const result = parseApo(await file.text());
      pendingApo = { name: file.name.replace(/\.txt$/i, ''), preampDb: result.preampDb, bands: result.bands };
      const apply = button(`Apply ${result.bands.length} bands`, 'apo-apply');
      apply.addEventListener('click', () =>
        applyPatch({ bands: result.bands, preampDb: result.preampDb }, `Imported ${result.bands.length} bands.`),
      );
      const save = button('Save as preset', 'apo-save');
      save.addEventListener('click', () => void saveApo());
      const warnings = el('p', 'drawer-warnings', result.warnings.length > 0 ? `${result.warnings.length} line(s) skipped.` : 'No warnings.');
      apoPreview.replaceChildren(warnings, apply, save);
      notify(`Read ${file.name}.`);
    } catch (error) {
      notify(messageOf(error), 'error');
    }
  });

  async function saveApo(): Promise<void> {
    if (!pendingApo) return;
    const now = Date.now();
    const preset: EqPreset = {
      id: typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `apo${now.toString(36)}`,
      name: pendingApo.name || 'Imported APO',
      source: 'apo',
      preampDb: pendingApo.preampDb,
      bands: pendingApo.bands,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await putPreset(db, preset);
      notify(`Saved “${preset.name}”.`);
      await reloadAll();
    } catch (error) {
      notify(messageOf(error), 'error');
    }
  }

  exportButton.addEventListener('click', () => {
    const chain = player.snapshot().chain;
    const { text, warnings } = exportApo({ preampDb: chain.preampDb, bands: chain.bands });
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const anchor = el('a');
    anchor.href = url;
    anchor.download = 'powermusic.txt';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify(warnings.length > 0 ? `Exported with ${warnings.length} warning(s).` : 'Exported powermusic.txt.');
  });

  // ---- AutoEQ ----
  const autoSection = section('AutoEQ', 'autoeq-section');
  const autoSearch = el('input', 'drawer-input');
  autoSearch.type = 'search';
  autoSearch.placeholder = 'Search headphones';
  autoSearch.setAttribute('aria-label', 'Search AutoEQ profiles');
  autoSearch.setAttribute('data-testid', 'autoeq-search');
  const autoList = el('ul', 'drawer-list');
  autoList.setAttribute('data-testid', 'autoeq-list');
  const autoAttribution = el('p', 'drawer-attribution');
  autoSection.body.append(autoSearch, autoList, autoAttribution);

  let autoIndex: AutoEqIndex | null = null;

  async function loadAutoIndex(): Promise<void> {
    if (autoIndex) {
      renderAutoList();
      return;
    }
    try {
      autoIndex = await fetchIndex();
      autoAttribution.textContent = autoIndex.attribution;
      renderAutoList();
    } catch (error) {
      autoList.replaceChildren(el('li', 'drawer-empty', `AutoEQ index unavailable: ${messageOf(error)}`));
    }
  }

  function renderAutoList(): void {
    const profiles: AutoEqIndexEntry[] = autoIndex?.profiles ?? [];
    if (profiles.length === 0) {
      autoList.replaceChildren(el('li', 'drawer-empty', 'No AutoEQ profiles are bundled in this build yet.'));
      return;
    }
    const query = autoSearch.value.trim().toLowerCase();
    const matches = profiles.filter((entry) => query === '' || entry.name.toLowerCase().includes(query)).slice(0, 50);
    autoList.replaceChildren(
      ...matches.map((entry) => {
        const item = el('li', 'drawer-item');
        const load = button(`${entry.name} · ${entry.source}`);
        load.setAttribute('data-testid', 'autoeq-profile');
        load.addEventListener('click', async () => {
          try {
            const profile = await fetchProfile(entry);
            applyPatch({ bands: profileToBands(profile), preampDb: profile.preampDb }, `Loaded ${profile.name}.`);
          } catch (error) {
            notify(messageOf(error), 'error');
          }
        });
        item.append(load);
        return item;
      }),
    );
    if (matches.length === 0) autoList.replaceChildren(el('li', 'drawer-empty', 'No profiles match that search.'));
  }

  autoSearch.addEventListener('input', () => renderAutoList());

  // ---- Bindings ----
  const bindingSection = section('Output bindings', 'bindings-section');
  const scopeSelect = el('select', 'eq-select');
  scopeSelect.setAttribute('aria-label', 'Binding scope');
  scopeSelect.setAttribute('data-testid', 'binding-scope');
  for (const [value, text] of [
    ['song', 'This song'],
    ['device', 'This output device'],
    ['category', 'Output category'],
  ] as const) {
    const option = el('option', undefined, text);
    option.value = value;
    scopeSelect.append(option);
  }
  const categorySelect = el('select', 'eq-select');
  categorySelect.setAttribute('aria-label', 'Output category');
  categorySelect.setAttribute('data-testid', 'binding-category');
  for (const category of OUTPUT_CATEGORIES) {
    const option = el('option', undefined, category);
    option.value = category;
    categorySelect.append(option);
  }
  const presetSelect = el('select', 'eq-select');
  presetSelect.setAttribute('aria-label', 'Preset for binding');
  presetSelect.setAttribute('data-testid', 'binding-preset');
  const bindButton = button('Bind preset', 'bind-preset');
  const bindingTarget = el('p', 'drawer-attribution');
  bindingTarget.setAttribute('data-testid', 'binding-target');
  const bindingList = el('ul', 'drawer-list');
  bindingList.setAttribute('data-testid', 'binding-list');
  bindingSection.body.append(scopeSelect, categorySelect, presetSelect, bindButton, bindingTarget, bindingList);

  function currentTarget(scope: BindingScope): { key: string; label: string } | null {
    const snapshot = player.snapshot();
    if (scope === 'song') {
      if (!snapshot.track) return null;
      return { key: snapshot.track.id, label: `${snapshot.track.title}` };
    }
    if (scope === 'device') {
      return { key: deviceKeyFor(snapshot.outputId, ''), label: snapshot.outputId === '' ? 'Default output' : 'Current output' };
    }
    return { key: categorySelect.value, label: categorySelect.value };
  }

  function refreshTarget(): void {
    const scope = scopeSelect.value as BindingScope;
    categorySelect.hidden = scope !== 'category';
    const target = currentTarget(scope);
    bindingTarget.textContent = target ? `Target: ${target.label}` : 'Play a track to bind it to this song.';
    bindButton.disabled = target === null;
  }

  function renderBindingForm(): void {
    const names = presetList(saved);
    presetSelect.replaceChildren(
      ...names.map((preset) => {
        const option = el('option', undefined, preset.name);
        option.value = preset.id;
        return option;
      }),
    );
    refreshTarget();
  }

  scopeSelect.addEventListener('change', refreshTarget);
  categorySelect.addEventListener('change', refreshTarget);

  bindButton.addEventListener('click', async () => {
    const scope = scopeSelect.value as BindingScope;
    const target = currentTarget(scope);
    if (!target || !presetSelect.value) return;
    const binding: PresetBinding = {
      key: bindingKey(scope, target.key),
      scope,
      targetKey: target.key,
      presetId: presetSelect.value,
    };
    try {
      await putBinding(db, binding);
      notify(`Bound ${presetSelect.selectedOptions[0]?.textContent ?? 'preset'} to ${target.label}.`);
      await reloadAll();
    } catch (error) {
      notify(messageOf(error), 'error');
    }
  });

  function renderBindingList(): void {
    const names = new Map(presetList(saved).map((preset) => [preset.id, preset.name]));
    bindingList.replaceChildren(
      ...bindings.map((binding) => {
        const item = el('li', 'drawer-item');
        item.setAttribute('data-testid', 'binding-item');
        const text = el('span', 'drawer-binding', `${binding.scope}: ${binding.targetKey} → ${names.get(binding.presetId) ?? binding.presetId}`);
        const remove = button('Remove');
        remove.addEventListener('click', async () => {
          await deleteBinding(db, binding.key);
          await reloadAll();
        });
        item.append(text, remove);
        return item;
      }),
    );
    if (bindings.length === 0) bindingList.replaceChildren(el('li', 'drawer-empty', 'No bindings yet.'));
  }

  // ---- Shared ----
  function applyPatch(patch: PresetPatch, message: string): void {
    player.updateChain(chainPatchFor(patch, player.snapshot().chain));
    notify(message);
  }

  const unsubscribe = player.subscribe(() => {
    if (isOpen && scopeSelect.value) refreshTarget();
  });

  element.append(header, status, appleSection.element, savedSection.element, apoSection.element, autoSection.element, bindingSection.element);
  root.append(element);

  const onKey = (event: KeyboardEvent): void => {
    if (isOpen && event.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);
  closeButton.addEventListener('click', () => close());

  function open(): void {
    isOpen = true;
    element.hidden = false;
    element.classList.add('is-open');
    void reloadAll().catch((error: unknown) => notify(messageOf(error), 'error'));
    void loadAutoIndex();
  }

  function close(): void {
    isOpen = false;
    element.hidden = true;
    element.classList.remove('is-open');
  }

  void reloadAll().catch((error: unknown) => notify(messageOf(error), 'error'));

  return {
    element,
    open,
    close,
    get isOpen() {
      return isOpen;
    },
    dispose(): void {
      unsubscribe();
      document.removeEventListener('keydown', onKey);
      element.remove();
    },
  };
}
