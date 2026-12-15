import {
  MUSICAL_MODES,
  PITCH_CLASSES,
  TIMBRE_LIST,
  VOICE_PARTS,
  VOICE_PART_ORDER,
  createMusicalKey,
  midiToLabel,
  parsePitchClass,
  toMidiNote,
  tonicMidiNote,
} from './musicTheory.js';
import {
  DEFAULT_PAGINATION_MODE_ENABLED,
  DEFAULT_PAGINATION_SCROLL_STYLE,
  MAX_PAGINATION_ZOOM,
  MIN_PAGINATION_ZOOM,
  PAGINATION_SCROLL_STYLES,
  PHONE_DEFAULT_ZOOM,
  buildCarolPaginationSequence,
  clampPaginationZoom,
  defaultZoomForViewport,
  findNearestStepIndex,
  findStepIndexForUnfoldedBeat,
  formatStepContextLabel,
  formatStepPositionLabel,
  formatStepPreviewLabel,
  nextStepInCarol,
  normalizePaginationScrollStyle,
  stepZoomPreset,
  tapDirectionForNormalizedX,
} from './paginationEngine.js';
import {
  DEFAULT_WHITE_KEY_WIDTH_PX,
  PIANO_KEY_SIZE_PRESETS,
  PianoKeyboardComponent,
  clampWhiteKeyWidthPx,
  matchingPresetOrNull,
  sizeButtonLabel,
} from './pianoKeyboard.js';
import {
  CarolScore,
  ScorePlaybackEngine,
  shouldAutoPlayTonicOnCarolChange,
} from './scoreEngine.js';
import { searchCarols } from './searchEngine.js';
import { SheetMusicViewer } from './sheetViewer.js';
import { CafeWebSynthesizer } from './synth.js';
import {
  adjacentCarol,
  availableLetters,
  carolThumbnailUrl,
  indexLetter,
  letterGroupPosition,
  nextCarolForLetter,
  scrubberIndexForPage,
} from './thumbBrowser.js';
import { ScreenWakeLockController } from './wakeLock.js';

const STORAGE_PREFS_KEY = 'cafe_carolers_web_prefs_v1';
const STORAGE_OVERRIDES_KEY = 'cafe_carolers_web_key_overrides_v1';

const PLAY_ICON_PATH = 'M8 5v14l11-7z';
const PAUSE_ICON_PATH = 'M6 19h4V5H6v14zm8-14v14h4V5h-4z';
const CHEVRON_DOWN_PATH = 'M16.59 8.59 12 13.17 7.41 8.59 6 10l6 6 6-6z';
const CHEVRON_UP_PATH = 'M12 8l-6 6 1.41 1.41L12 10.83l4.59 4.58L18 14z';

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

class CafeCarolersWebApp {
  constructor() {
    this.synth = new CafeWebSynthesizer();
    this.practiceEngine = new ScorePlaybackEngine(this.synth);
    this.wakeLock = new ScreenWakeLockController();
    this.isPlayingSequence = false;

    this.bundledDoc = null;
    this.doc = null;
    this.scoresByCarolId = new Map();
    this.scoresByPage = new Map();

    // User preferences (persisted in localStorage)
    this.prefs = this.loadPrefs();
    this.manualKeyOverrides = this.loadOverrides(); // anchorPage -> { tonicId, modeId }
    this.externalPageKeys = new Map();

    // UI state
    this.currentPageIndex = 0;
    this.currentCarol = null;
    this.detectedKey = null;
    this.isPaginationMode = Boolean(this.prefs.paginationModeEnabled);
    this.paginationScrollStyle = normalizePaginationScrollStyle(this.prefs.paginationScrollStyle);
    this.isPianoPopupOpen = !this.isPaginationMode;
    this.isPianoExpanded = true;
    this.isKeyPickerExpanded = false;
    this.pickerMode = MUSICAL_MODES.MAJOR;
    this.isPracticePanelOpen = false;
    this.isSearchOpen = false;
    this.isThumbBarOpen = false;
    this.thumbPreviewCarol = null;
    this.preScrubAnchorPage = null;
    this.isThumbScrubbing = false;
    this.thumbFilmstripCards = new Map();
    this.isPracticeFollowPagination = true;
    this.lastFollowedPlaybackBeat = -1;
    this.paginationSteps = [];
    this.paginationStepIndex = 0;
    this.paginationPassNumber = 1;
    this.paginationViewportW = typeof window !== 'undefined' ? Math.max(320, window.innerWidth - 20) : 395;
    this.paginationViewportH = typeof window !== 'undefined' ? Math.max(320, window.innerHeight - 130) : 680;
    this.paginationZoom = this.prefs.paginationZoom != null
      ? clampPaginationZoom(this.prefs.paginationZoom)
      : defaultZoomForViewport(this.paginationViewportW, this.paginationViewportH);
    this.tapCueTimer = null;
    this.searchQuery = '';
    this.selectedKeyFilter = null; // semitone or null
    this.tappedNote = null;
    this.lastAnnouncedCarolAnchorPage = null;

    this.autoPlayTimer = null;
    this.toastTimer = null;
    this.tappedNoteTimer = null;
    this.isScrubbing = false;

    this.cacheDom();
    this.initComponents();
    this.bindEvents();
    this.applyPrefsToUi();
    this.registerServiceWorker();
    this.synth.loadPianoSoundFont('assets/grand_piano.sf2');
    this.loadBundledData();
  }

  loadPrefs() {
    const defaults = {
      autoPlayOnCarolChange: true,
      tonicPlaybackMode: 'TONIC_ARPEGGIO',
      synthTimbre: 'WARM_PIANO',
      baseOctave: 4,
      keyboardWhiteKeyWidthPx: DEFAULT_WHITE_KEY_WIDTH_PX,
      paginationZoom: null,
      paginationModeEnabled: DEFAULT_PAGINATION_MODE_ENABLED,
      paginationScrollStyle: DEFAULT_PAGINATION_SCROLL_STYLE,
    };
    try {
      const raw = localStorage.getItem(STORAGE_PREFS_KEY);
      if (!raw) return defaults;
      return { ...defaults, ...JSON.parse(raw) };
    } catch {
      return defaults;
    }
  }

  savePrefs() {
    try {
      localStorage.setItem(STORAGE_PREFS_KEY, JSON.stringify(this.prefs));
    } catch {
      // ignore storage quota / private mode
    }
  }

  loadOverrides() {
    try {
      const raw = localStorage.getItem(STORAGE_OVERRIDES_KEY);
      if (!raw) return new Map();
      return new Map(Object.entries(JSON.parse(raw)).map(([k, v]) => [Number(k), v]));
    } catch {
      return new Map();
    }
  }

  saveOverrides() {
    try {
      const obj = {};
      for (const [k, v] of this.manualKeyOverrides.entries()) obj[k] = v;
      localStorage.setItem(STORAGE_OVERRIDES_KEY, JSON.stringify(obj));
    } catch {
      // ignore
    }
  }

  cacheDom() {
    const q = (id) => document.getElementById(id);
    this.el = {
      // Header
      btnLogoSearch: q('btn-logo-search'),
      btnTitleSearch: q('btn-title-search'),
      carolTitle: q('carol-title'),
      pageSubtitle: q('page-subtitle'),
      topbarKeyChip: q('topbar-key-chip'),
      btnPrevPage: q('btn-prev-page'),
      btnNextPage: q('btn-next-page'),
      btnZoomOut: q('btn-zoom-out'),
      btnZoomReset: q('btn-zoom-reset'),
      btnZoomIn: q('btn-zoom-in'),
      btnTogglePaginate: q('btn-toggle-paginate'),
      btnToggleThumb: q('btn-toggle-thumb'),
      btnOpenSearch: q('btn-open-search'),
      btnTogglePractice: q('btn-toggle-practice'),
      btnTogglePiano: q('btn-toggle-piano'),

      // Quick-Thumb Carol Browser
      thumbBar: q('thumb-bar'),
      btnPrevCarol: q('btn-prev-carol'),
      thumbScrubber: q('thumb-scrubber'),
      btnNextCarol: q('btn-next-carol'),
      thumbPositionBadge: q('thumb-position-badge'),
      btnCloseThumb: q('btn-close-thumb'),
      thumbLetterRail: q('thumb-letter-rail'),
      thumbFilmstrip: q('thumb-filmstrip'),
      thumbCallout: q('thumb-callout'),
      thumbCalloutImg: q('thumb-callout-img'),
      thumbCalloutLetter: q('thumb-callout-letter'),
      thumbCalloutMeta: q('thumb-callout-meta'),
      thumbCalloutKey: q('thumb-callout-key'),
      thumbCalloutTitle: q('thumb-callout-title'),

      // Stage
      stage: q('sheet-stage'),
      btnStagePrev: q('btn-stage-prev'),
      btnStageNext: q('btn-stage-next'),
      toastBanner: q('toast-banner'),
      toastBannerText: q('toast-banner-text'),
      stageTapCueLeft: q('stage-tap-cue-left'),
      stageTapCueRight: q('stage-tap-cue-right'),
      stageRepeatCue: q('stage-repeat-cue'),
      stageRepeatCueText: q('stage-repeat-cue-text'),

      // Tap-to-Paginate Flow Bar
      paginationBar: q('pagination-bar'),
      btnFlowPrev: q('btn-flow-prev'),
      flowStepCounter: q('flow-step-counter'),
      flowContextBadge: q('flow-context-badge'),
      flowTapHint: q('flow-tap-hint'),
      flowNextPreview: q('flow-next-preview'),
      btnFlowScrollStyle: q('btn-flow-scroll-style'),
      btnFlowZoomOut: q('btn-flow-zoom-out'),
      btnFlowZoomToggle: q('btn-flow-zoom-toggle'),
      btnFlowZoomIn: q('btn-flow-zoom-in'),
      btnFlowNext: q('btn-flow-next'),
      btnFlowClose: q('btn-flow-close'),

      // Piano Popup
      pianoPopup: q('piano-popup'),
      btnKeyPicker: q('btn-key-picker'),
      pianoKeyName: q('piano-key-name'),
      pianoKeySource: q('piano-key-source'),
      btnPlayRoot: q('btn-play-root'),
      btnPlayArp: q('btn-play-arp'),
      btnStopSynth: q('btn-stop-synth'),
      btnPianoCollapse: q('btn-piano-collapse'),
      iconPianoCollapse: q('icon-piano-collapse'),
      btnPianoClose: q('btn-piano-close'),
      startingPitchesRow: q('starting-pitches-row'),
      keyPickerDrawer: q('key-picker-drawer'),
      btnModeMajor: q('btn-mode-major'),
      btnModeMinor: q('btn-mode-minor'),
      btnResetKey: q('btn-reset-key'),
      keyPickerGrid: q('key-picker-grid'),
      pianoBody: q('piano-body'),
      chkAutoplay: q('chk-autoplay'),
      btnAutoplayRoot: q('btn-autoplay-root'),
      btnAutoplayArp: q('btn-autoplay-arp'),
      timbrePills: q('timbre-pills'),
      btnOctDown: q('btn-oct-down'),
      octaveLabel: q('octave-label'),
      btnOctUp: q('btn-oct-up'),
      btnKeySize: q('btn-key-size'),
      keySizeLabel: q('key-size-label'),
      keySizeMenu: q('key-size-menu'),
      pianoKeyboard: q('piano-keyboard'),

      // Practice Panel
      practicePanel: q('practice-panel'),
      btnPracticePlay: q('btn-practice-play'),
      iconPracticePlay: q('icon-practice-play'),
      btnPracticeRestart: q('btn-practice-restart'),
      practiceHeading: q('practice-heading'),
      practiceSectionBadge: q('practice-section-badge'),
      practiceTripletBadge: q('practice-triplet-badge'),
      practiceStatusLine: q('practice-status-line'),
      practiceTimeReadout: q('practice-time-readout'),
      btnPracticeClose: q('btn-practice-close'),
      practiceControlsBody: q('practice-controls-body'),
      practiceScrubber: q('practice-scrubber'),
      btnPartsAll: q('btn-parts-all'),
      satbToggles: q('satb-toggles'),
      btnBpmMinus: q('btn-bpm-minus'),
      tempoBpmReadout: q('tempo-bpm-readout'),
      btnBpmPlus: q('btn-bpm-plus'),
      tempoSlider: q('tempo-slider'),
      btnTempoReset: q('btn-tempo-reset'),
      btnPracticeFollow: q('btn-practice-follow'),
      practiceFollowLabel: q('practice-follow-label'),
      practiceFlowStatus: q('practice-flow-status'),
      btnPracticeScrollStyle: q('btn-practice-scroll-style'),
      practiceFlowZoomWrap: q('practice-flow-zoom-wrap'),
      btnPracticeZoomOut: q('btn-practice-zoom-out'),
      btnPracticeZoomToggle: q('btn-practice-zoom-toggle'),
      btnPracticeZoomIn: q('btn-practice-zoom-in'),

      // Floating launchers
      floatingLaunchers: q('floating-launchers'),
      fabQuickKey: q('fab-quick-key'),
      fabQuickKeyLabel: q('fab-quick-key-label'),
      fabOpenPractice: q('fab-open-practice'),
      fabOpenPiano: q('fab-open-piano'),

      // Search Modal
      searchModal: q('search-modal'),
      searchModalSub: q('search-modal-sub'),
      btnCloseSearch: q('btn-close-search'),
      searchInput: q('search-input'),
      btnClearSearch: q('btn-clear-search'),
      btnJumpCover: q('btn-jump-cover'),
      btnJumpToc: q('btn-jump-toc'),
      inputOpenPdf: q('input-open-pdf'),
      btnRestoreBundled: q('btn-restore-bundled'),
      searchKeyFilters: q('search-key-filters'),
      searchResultsList: q('search-results-list'),
    };
  }

  initComponents() {
    this.viewer = new SheetMusicViewer(this.el.stage, {
      onNoteTap: (pageIndex, nx, ny) => this.handleNoteTap(pageIndex, nx, ny),
      onNoteLongPress: (pageIndex, nx, ny) => this.handleNoteLongPress(pageIndex, nx, ny),
      onPaginationTap: (nx) => this.handlePaginationTap(nx),
      onPaginationViewportChanged: (w, h) => this.handlePaginationViewportChanged(w, h),
      onPaginationZoomPinchUpdate: (newZoom) => this.handlePaginationZoomPinchUpdate(newZoom),
      onPaginationCameraSettled: (finalZoom, fx, fy, persistZoom) =>
        this.handlePaginationCameraSettled(finalZoom, fx, fy, persistZoom),
      onSwipePage: (delta) => {
        if (!this.isPaginationMode) {
          this.goToPage(this.currentPageIndex + delta);
        }
      },
      onZoomChange: (scale) => {
        this.el.btnZoomReset.textContent = `${Math.round(scale * 100)}%`;
      },
      onExternalPageKeyDetected: (pageIndex, detected) => {
        this.externalPageKeys.set(pageIndex, detected);
        if (this.currentPageIndex === pageIndex && !this.doc?.isBundledDefault) {
          this.refreshDetectedKey({ triggerAutoPlay: true });
        }
      },
    });

    this.piano = new PianoKeyboardComponent(this.el.pianoKeyboard, {
      onNoteOn: (midi) => this.synth.noteOn(midi, 0.88, 0, true),
      onNoteOff: (midi) => this.synth.noteOff(midi, 0),
      onLayoutChange: ({ whiteKeyWidthPx, rangeLabel, sizeLabel, persist }) => {
        if (this.el.octaveLabel) this.el.octaveLabel.textContent = rangeLabel;
        if (this.el.keySizeLabel) this.el.keySizeLabel.textContent = `Size: ${sizeLabel}`;
        this.prefs.keyboardWhiteKeyWidthPx = clampWhiteKeyWidthPx(whiteKeyWidthPx);
        this.renderKeySizeMenuState();
        if (persist) {
          this.savePrefs();
        }
      },
    });
    this.isKeySizeMenuOpen = false;
    this.lastAutoScrolledKeySig = null;

    // Build static button groups
    this.buildTimbreButtons();
    this.buildKeySizeMenu();
    this.buildKeyPickerGrid();
    this.buildSatbButtons();
    this.buildSearchKeyFilters();

    // Subscribe to synth state (lights up piano keys live during arpeggios / root playback)
    this.synth.subscribe(({ activeMidiNotes, isPlayingSequence }) => {
      this.piano.setActiveMidiNotes(activeMidiNotes);
      this.isPlayingSequence = Boolean(isPlayingSequence);
      this.el.btnStopSynth.classList.toggle('is-hidden', !isPlayingSequence);
      this.syncWakeLock();
    });

    // Subscribe to Practice Mode playback engine
    this.practiceEngine.subscribe((snap) => this.renderPracticeState(snap));
  }

  buildTimbreButtons() {
    this.el.timbrePills.innerHTML = '';
    for (const timbre of TIMBRE_LIST) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'timbre-btn';
      btn.dataset.timbre = timbre.id;
      btn.textContent = timbre.shortName;
      btn.title = timbre.displayName;
      btn.addEventListener('click', () => {
        this.prefs.synthTimbre = timbre.id;
        this.synth.setTimbre(timbre.id);
        this.savePrefs();
        this.applyPrefsToUi();
      });
      this.el.timbrePills.appendChild(btn);
    }
  }

  buildKeySizeMenu() {
    if (!this.el.keySizeMenu) return;
    this.el.keySizeMenu.innerHTML = '';
    for (const preset of PIANO_KEY_SIZE_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'key-size-option';
      btn.setAttribute('role', 'menuitem');
      btn.dataset.presetId = preset.id;
      btn.innerHTML = `
        <span class="key-size-option__title">${preset.menuTitle}</span>
        <span class="key-size-option__sub">${preset.menuSubtitle}</span>
      `;
      btn.addEventListener('click', () => {
        this.setKeySizeMenuOpen(false);
        this.prefs.keyboardWhiteKeyWidthPx = preset.whiteKeyWidthPx;
        this.savePrefs();
        this.piano.setWhiteKeyWidthPx(preset.whiteKeyWidthPx, { preserveCenter: false, persist: false });
      });
      this.el.keySizeMenu.appendChild(btn);
    }
    const hint = document.createElement('div');
    hint.className = 'key-size-menu__hint';
    hint.textContent = '3 fingers: scroll • 4 fingers: pinch size';
    this.el.keySizeMenu.appendChild(hint);
    this.renderKeySizeMenuState();
  }

  setKeySizeMenuOpen(open) {
    this.isKeySizeMenuOpen = Boolean(open);
    if (this.el.keySizeMenu) {
      this.el.keySizeMenu.classList.toggle('is-hidden', !this.isKeySizeMenuOpen);
    }
    if (this.el.btnKeySize) {
      this.el.btnKeySize.setAttribute('aria-expanded', String(this.isKeySizeMenuOpen));
    }
  }

  renderKeySizeMenuState() {
    if (!this.el.keySizeMenu) return;
    const activePreset = matchingPresetOrNull(this.prefs.keyboardWhiteKeyWidthPx);
    for (const btn of this.el.keySizeMenu.querySelectorAll('.key-size-option')) {
      const isSelected = Boolean(activePreset && btn.dataset.presetId === activePreset.id);
      btn.classList.toggle('is-active', isSelected);
      const titleEl = btn.querySelector('.key-size-option__title');
      const preset = PIANO_KEY_SIZE_PRESETS.find((p) => p.id === btn.dataset.presetId);
      if (titleEl && preset) {
        titleEl.textContent = isSelected ? `✓ ${preset.menuTitle}` : preset.menuTitle;
      }
    }
    if (this.el.keySizeLabel) {
      this.el.keySizeLabel.textContent = `Size: ${sizeButtonLabel(this.prefs.keyboardWhiteKeyWidthPx)}`;
    }
  }

  buildKeyPickerGrid() {
    this.el.keyPickerGrid.innerHTML = '';
    for (const pc of PITCH_CLASSES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'key-option-btn';
      btn.dataset.semitone = String(pc.semitone);
      btn.textContent = pc.displayName;
      btn.addEventListener('click', () => this.selectManualKey(pc, this.pickerMode));
      this.el.keyPickerGrid.appendChild(btn);
    }
  }

  buildSatbButtons() {
    this.el.satbToggles.innerHTML = '';
    for (const code of VOICE_PART_ORDER) {
      const part = VOICE_PARTS[code];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'part-pill is-active';
      btn.dataset.part = code;
      btn.innerHTML = `<span class="part-pill__dot" style="background:${part.color}"></span><span>${part.displayName}</span>`;
      btn.addEventListener('click', () => this.practiceEngine.togglePart(code));
      this.el.satbToggles.appendChild(btn);
    }
  }

  buildSearchKeyFilters() {
    this.el.searchKeyFilters.innerHTML = '';
    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'key-filter-chip is-active';
    allBtn.dataset.semitone = '';
    allBtn.textContent = 'All Keys';
    allBtn.addEventListener('click', () => this.setSearchKeyFilter(null));
    this.el.searchKeyFilters.appendChild(allBtn);

    for (const pc of PITCH_CLASSES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'key-filter-chip';
      btn.dataset.semitone = String(pc.semitone);
      btn.textContent = pc.displayName;
      btn.addEventListener('click', () => {
        const next = this.selectedKeyFilter === pc.semitone ? null : pc.semitone;
        this.setSearchKeyFilter(next);
      });
      this.el.searchKeyFilters.appendChild(btn);
    }
  }

  bindEvents() {
    // Unlock Web Audio on first user interaction anywhere
    const unlockOnce = () => {
      this.synth.unlock();
    };
    window.addEventListener('pointerdown', unlockOnce, { passive: true });
    window.addEventListener('keydown', unlockOnce, { passive: true });

    // Header navigation & actions
    this.el.btnLogoSearch.addEventListener('click', () => this.openSearch());
    this.el.btnTitleSearch.addEventListener('click', () => this.openSearch());
    this.el.topbarKeyChip.addEventListener('click', (e) => {
      e.stopPropagation();
      this.playCurrentTonicWithPreferredMode();
    });
    this.el.topbarKeyChip.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        this.playCurrentTonicWithPreferredMode();
      }
    });

    this.el.btnPrevPage.addEventListener('click', () => this.handleDirectionalStep(-1));
    this.el.btnNextPage.addEventListener('click', () => this.handleDirectionalStep(+1));
    this.el.btnStagePrev.addEventListener('click', () => this.handleDirectionalStep(-1));
    this.el.btnStageNext.addEventListener('click', () => this.handleDirectionalStep(+1));

    this.el.btnZoomOut.addEventListener('click', () => this.viewer.zoomOut());
    this.el.btnZoomReset.addEventListener('click', () => this.viewer.resetZoom());
    this.el.btnZoomIn.addEventListener('click', () => this.viewer.zoomIn());

    this.el.btnTogglePaginate.addEventListener('click', () => this.togglePaginationMode());
    this.el.btnFlowPrev.addEventListener('click', () => this.stepPagination(-1));
    this.el.btnFlowNext.addEventListener('click', () => this.stepPagination(+1));
    this.el.btnFlowScrollStyle.addEventListener('click', () => this.togglePaginationScrollStyle());
    this.el.btnFlowZoomOut.addEventListener('click', () => this.stepPaginationZoom(-1));
    this.el.btnFlowZoomToggle.addEventListener('click', () => this.togglePaginationDefaultZoom());
    this.el.btnFlowZoomIn.addEventListener('click', () => this.stepPaginationZoom(+1));
    this.el.btnFlowClose.addEventListener('click', () => this.closePaginationMode());

    this.el.btnToggleThumb.addEventListener('click', () => this.toggleThumbBar());
    this.el.btnCloseThumb.addEventListener('click', () => this.closeThumbBar());
    this.el.btnPrevCarol.addEventListener('click', () => this.jumpToAdjacentCarol(-1));
    this.el.btnNextCarol.addEventListener('click', () => this.jumpToAdjacentCarol(+1));

    this.el.thumbScrubber.addEventListener('input', (e) => {
      this.handleThumbScrubInput(Number(e.target.value));
    });
    const commitThumbScrub = () => this.handleThumbScrubCommit();
    this.el.thumbScrubber.addEventListener('change', commitThumbScrub);
    this.el.thumbScrubber.addEventListener('pointerup', commitThumbScrub);
    this.el.thumbScrubber.addEventListener('pointercancel', commitThumbScrub);

    this.el.thumbFilmstrip.addEventListener(
      'wheel',
      (e) => {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          e.preventDefault();
          this.el.thumbFilmstrip.scrollLeft += e.deltaY;
        }
      },
      { passive: false }
    );

    this.el.btnOpenSearch.addEventListener('click', () => this.openSearch());
    this.el.btnTogglePractice.addEventListener('click', () => this.togglePracticePanel());
    this.el.btnTogglePiano.addEventListener('click', () => this.togglePianoPopup());

    // Piano Popup events
    this.el.btnKeyPicker.addEventListener('click', () => {
      this.isKeyPickerExpanded = !this.isKeyPickerExpanded;
      if (this.isKeyPickerExpanded && this.detectedKey) {
        this.pickerMode = this.detectedKey.key.mode;
      }
      this.renderKeyPicker();
    });
    this.el.btnModeMajor.addEventListener('click', () => {
      this.pickerMode = MUSICAL_MODES.MAJOR;
      this.renderKeyPicker();
    });
    this.el.btnModeMinor.addEventListener('click', () => {
      this.pickerMode = MUSICAL_MODES.MINOR;
      this.renderKeyPicker();
    });
    this.el.btnResetKey.addEventListener('click', () => this.resetManualKeyOverride());

    this.el.btnPlayRoot.addEventListener('click', () => this.playCurrentRoot());
    this.el.btnPlayArp.addEventListener('click', () => this.playCurrentArpeggio());
    this.el.btnStopSynth.addEventListener('click', () => this.stopAllPlayback());
    this.el.btnPianoCollapse.addEventListener('click', () => {
      this.isPianoExpanded = !this.isPianoExpanded;
      this.renderOverlayVisibility();
    });
    this.el.btnPianoClose.addEventListener('click', () => this.setPianoPopupOpen(false));

    this.el.chkAutoplay.addEventListener('change', (e) => {
      this.prefs.autoPlayOnCarolChange = Boolean(e.target.checked);
      this.savePrefs();
    });
    this.el.btnAutoplayRoot.addEventListener('click', () => {
      this.prefs.tonicPlaybackMode = 'ROOT_NOTE';
      this.savePrefs();
      this.applyPrefsToUi();
    });
    this.el.btnAutoplayArp.addEventListener('click', () => {
      this.prefs.tonicPlaybackMode = 'TONIC_ARPEGGIO';
      this.savePrefs();
      this.applyPrefsToUi();
    });
    this.el.btnOctDown.addEventListener('click', () => this.shiftOctave(-1));
    this.el.btnOctUp.addEventListener('click', () => this.shiftOctave(1));
    this.el.btnKeySize.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setKeySizeMenuOpen(!this.isKeySizeMenuOpen);
    });
    window.addEventListener('click', (e) => {
      if (this.isKeySizeMenuOpen && !this.el.keySizeMenu.contains(e.target) && !this.el.btnKeySize.contains(e.target)) {
        this.setKeySizeMenuOpen(false);
      }
    });

    // Practice Panel events
    this.el.btnPracticePlay.addEventListener('click', () => {
      this.cancelAutoPlay();
      this.synth.cancelSequence();
      this.practiceEngine.togglePlayPause();
    });
    this.el.btnPracticeRestart.addEventListener('click', () => {
      this.cancelAutoPlay();
      this.synth.cancelSequence();
      this.practiceEngine.restart();
    });
    this.el.btnPracticeClose.addEventListener('click', () => this.closePracticePanel());
    this.el.btnPartsAll.addEventListener('click', () => this.practiceEngine.enableAllParts());

    this.el.practiceScrubber.addEventListener('pointerdown', () => { this.isScrubbing = true; });
    this.el.practiceScrubber.addEventListener('input', (e) => {
      const pct = Number(e.target.value) / 1000;
      this.practiceEngine.seekToProgress(pct);
    });
    const endScrub = () => { this.isScrubbing = false; };
    this.el.practiceScrubber.addEventListener('pointerup', endScrub);
    this.el.practiceScrubber.addEventListener('change', endScrub);

    this.el.btnBpmMinus.addEventListener('click', () => this.practiceEngine.adjustBpm(-5));
    this.el.btnBpmPlus.addEventListener('click', () => this.practiceEngine.adjustBpm(5));
    this.el.tempoSlider.addEventListener('input', (e) => {
      this.practiceEngine.setTempoMultiplier(Number(e.target.value) / 100);
    });
    this.el.btnTempoReset.addEventListener('click', () => this.practiceEngine.resetTempo());
    this.el.btnPracticeFollow.addEventListener('click', () => this.togglePracticeFollowPagination());
    this.el.btnPracticeScrollStyle.addEventListener('click', () => this.togglePaginationScrollStyle());
    this.el.btnPracticeZoomOut.addEventListener('click', () => this.stepPaginationZoom(-1));
    this.el.btnPracticeZoomToggle.addEventListener('click', () => this.togglePaginationDefaultZoom());
    this.el.btnPracticeZoomIn.addEventListener('click', () => this.stepPaginationZoom(+1));

    // Floating launchers
    this.el.fabQuickKey.addEventListener('click', () => this.playCurrentTonicWithPreferredMode());
    this.el.fabOpenPractice.addEventListener('click', () => this.togglePracticePanel());
    this.el.fabOpenPiano.addEventListener('click', () => this.setPianoPopupOpen(true));

    // Search Modal events
    this.el.btnCloseSearch.addEventListener('click', () => this.closeSearch());
    this.el.searchModal.addEventListener('click', (e) => {
      if (e.target === this.el.searchModal) this.closeSearch();
    });
    this.el.searchInput.addEventListener('input', (e) => {
      this.searchQuery = e.target.value;
      this.el.btnClearSearch.classList.toggle('is-hidden', !this.searchQuery);
      this.renderSearchResults();
    });
    this.el.btnClearSearch.addEventListener('click', () => {
      this.searchQuery = '';
      this.el.searchInput.value = '';
      this.el.btnClearSearch.classList.add('is-hidden');
      this.renderSearchResults();
      this.el.searchInput.focus();
    });
    this.el.btnJumpCover.addEventListener('click', () => {
      this.closeSearch();
      this.goToPage(0, { triggerAutoPlay: false });
    });
    this.el.btnJumpToc.addEventListener('click', () => {
      this.closeSearch();
      this.goToPage(1, { triggerAutoPlay: false });
    });
    this.el.inputOpenPdf.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) this.openExternalPdf(file);
      e.target.value = '';
    });
    this.el.btnRestoreBundled.addEventListener('click', () => this.restoreBundledSongbook());

    // Keyboard shortcuts + computer-keyboard piano playing
    window.addEventListener('keydown', (e) => this.handleGlobalKeyDown(e));
    window.addEventListener('keyup', (e) => {
      this.piano.handleComputerKeyUp(e);
    });
    window.addEventListener('pagehide', () => {
      this.wakeLock.release();
    });
  }

  syncWakeLock() {
    const active = Boolean(
      this.practiceEngine?.state?.isPlaying ||
      this.isPlayingSequence ||
      this.isPaginationMode
    );
    this.wakeLock.setActive(active);
  }

  applyPrefsToUi() {
    this.synth.setTimbre(this.prefs.synthTimbre);
    this.piano.setWhiteKeyWidthPx(this.prefs.keyboardWhiteKeyWidthPx, { preserveCenter: false, persist: false });
    this.piano.setBaseOctave(this.prefs.baseOctave, { autoScroll: true });
    this.viewer.setPaginationScrollStyle(this.paginationScrollStyle);

    this.el.chkAutoplay.checked = Boolean(this.prefs.autoPlayOnCarolChange);
    this.el.btnAutoplayRoot.classList.toggle('is-active', this.prefs.tonicPlaybackMode === 'ROOT_NOTE');
    this.el.btnAutoplayArp.classList.toggle('is-active', this.prefs.tonicPlaybackMode === 'TONIC_ARPEGGIO');
    this.renderKeySizeMenuState();

    for (const btn of this.el.timbrePills.querySelectorAll('.timbre-btn')) {
      btn.classList.toggle('is-active', btn.dataset.timbre === this.prefs.synthTimbre);
    }
  }

  async loadBundledData() {
    try {
      const [songbookRes, scoresRes] = await Promise.all([
        fetch('assets/cafecarols_songbook.json'),
        fetch('assets/cafecarols_scores.json'),
      ]);
      if (!songbookRes.ok || !scoresRes.ok) {
        throw new Error('Failed to load bundled songbook data');
      }

      const [songbookJson, scoresJson] = await Promise.all([
        songbookRes.json(),
        scoresRes.json(),
      ]);

      this.scoresByCarolId.clear();
      this.scoresByPage.clear();
      for (const dto of scoresJson.scores || []) {
        const score = new CarolScore(dto);
        this.scoresByCarolId.set(score.carolId, score);
        for (const pageIdx of score.notesByPage.keys()) {
          if (!this.scoresByPage.has(pageIdx)) {
            this.scoresByPage.set(pageIdx, score);
          }
        }
      }

      const carols = (songbookJson.carols || []).map((c) => {
        const key = createMusicalKey(c.fallbackTonic, c.fallbackMode);
        const startingPitches = (c.startingPitches || [])
          .map(parsePitchClass)
          .filter(Boolean);
        return {
          id: `carol_${c.songNumber}`,
          songNumber: c.songNumber,
          title: c.title,
          aliases: c.aliases || [],
          credit: c.credit || '',
          startPageIndex: c.startPageIndex,
          endPageIndex: c.endPageIndex,
          searchText: c.searchText || '',
          defaultDetectedKey: {
            key,
            sourceLabel: 'Detected Key',
            startingPitches,
            isManual: false,
          },
          detectedKey: {
            key,
            sourceLabel: 'Detected Key',
            startingPitches,
            isManual: false,
          },
        };
      });

      this.bundledDoc = {
        title: songbookJson.title || 'CafeCarols2026.pdf',
        pageCount: songbookJson.pageCount || 52,
        isBundledDefault: true,
        carols,
      };

      this.doc = this.bundledDoc;
      this.applyStoredOverridesToDoc();
      this.viewer.useBundledSongbook(this.doc.pageCount);
      this.rebuildPaginationSequence({ preservePosition: false });
      this.rebuildThumbBar();

      // Optional URL hash deep link (e.g. #p=5)
      let startPage = 0;
      const hashMatch = window.location.hash.match(/^#p=(\d+)$/);
      if (hashMatch) {
        const p = parseInt(hashMatch[1], 10) - 1;
        if (p >= 0 && p < this.doc.pageCount) startPage = p;
      }

      this.renderOverlayVisibility();
      this.goToPage(startPage, { triggerAutoPlay: false });
    } catch (err) {
      console.error(err);
      this.el.carolTitle.textContent = 'Café Carolers';
      this.el.pageSubtitle.textContent = 'Serve this folder over HTTP (e.g. python3 -m http.server) to load assets';
    }
  }

  applyStoredOverridesToDoc() {
    if (!this.doc) return;
    for (const carol of this.doc.carols) {
      const ov = this.manualKeyOverrides.get(carol.startPageIndex);
      if (ov) {
        carol.detectedKey = {
          key: createMusicalKey(ov.tonicId, ov.modeId),
          sourceLabel: 'Manual Key',
          startingPitches: carol.defaultDetectedKey.startingPitches,
          isManual: true,
        };
      } else {
        carol.detectedKey = carol.defaultDetectedKey;
      }
    }
  }

  findCarolForPage(pageIndex) {
    if (!this.doc) return null;
    return this.doc.carols.find(
      (c) => pageIndex >= c.startPageIndex && pageIndex <= c.endPageIndex
    ) || null;
  }

  goToPage(pageIndex, { triggerAutoPlay = true, forceNewCarol = false, fromPaginationStep = false, slideDirection = 0 } = {}) {
    if (!this.doc) return;
    const clamped = Math.max(0, Math.min(this.doc.pageCount - 1, pageIndex));
    this.currentPageIndex = clamped;
    this.currentCarol = this.findCarolForPage(clamped);
    this.isKeyPickerExpanded = false;

    if (!fromPaginationStep) {
      const currentStep = this.getCurrentPaginationStep();
      const sameCarolScope = this.currentCarol
        ? currentStep?.carolId === this.currentCarol.id
        : Boolean(currentStep && !currentStep.carolId && currentStep.pageIndex === clamped);
      if (forceNewCarol || !sameCarolScope || !this.paginationSteps.length) {
        this.paginationPassNumber = 1;
        this.rebuildPaginationSequence({ preservePosition: false, applyCamera: false });
      } else if (!currentStep || currentStep.pageIndex !== clamped) {
        const firstOnPage = this.paginationSteps.findIndex((s) => s.pageIndex === clamped);
        this.paginationStepIndex = firstOnPage >= 0 ? firstOnPage : 0;
      }
    }

    // Update URL hash quietly for shareable links
    try {
      const nextHash = `#p=${clamped + 1}`;
      if (window.location.hash !== nextHash) {
        history.replaceState(null, '', nextHash);
      }
    } catch {
      // ignore
    }

    // Load corresponding SATB score for Practice Mode (seamless across multi-page carols)
    const score = this.doc.isBundledDefault && this.currentCarol
      ? (this.scoresByCarolId.get(this.currentCarol.id) || null)
      : null;
    this.practiceEngine.loadScore(score);

    // Render sheet image or PDF page, framing active pagination window (with fast smooth slide on adjacent carol page turns)
    if (this.isCameraPaginationActive()) {
      this.viewer.setPaginationCamera(this.getCurrentPaginationStep(), this.paginationZoom, { animate: false });
    }
    this.viewer.showPage(clamped, { slideDirection });

    // Update detected key + auto-play logic
    if (forceNewCarol) this.lastAnnouncedCarolAnchorPage = null;
    this.refreshDetectedKey({ triggerAutoPlay });
    this.renderHeader();
    this.renderKeyPicker();
    this.renderOverlayVisibility();
    this.renderPaginationBar();
    this.syncThumbBarState({ scrollFilmstrip: true, instant: this.isThumbScrubbing });
  }

  refreshDetectedKey({ triggerAutoPlay = true } = {}) {
    if (!this.doc) return;
    const page = this.currentPageIndex;
    const carol = this.currentCarol;
    const anchor = carol ? carol.startPageIndex : page;

    let detected = null;
    const ov = this.manualKeyOverrides.get(anchor);
    if (ov) {
      detected = {
        key: createMusicalKey(ov.tonicId, ov.modeId),
        sourceLabel: 'Manual Key',
        startingPitches: carol?.defaultDetectedKey?.startingPitches || [],
        isManual: true,
      };
    } else if (carol) {
      detected = carol.detectedKey;
    } else if (!this.doc.isBundledDefault) {
      detected = this.externalPageKeys.get(page) || null;
    }

    this.detectedKey = detected;
    this.renderKeyUi();

    const isNewCarol = anchor !== this.lastAnnouncedCarolAnchorPage;
    if (detected && isNewCarol) {
      const canAutoPlay = triggerAutoPlay && shouldAutoPlayTonicOnCarolChange({
        autoPlayOnCarolChange: this.prefs.autoPlayOnCarolChange,
        isPracticePanelOpen: this.isPracticePanelOpen,
        isPracticePlaying: this.practiceEngine.state.isPlaying,
        isThumbScrubbing: this.isThumbScrubbing,
      });
      if (canAutoPlay) {
        this.lastAnnouncedCarolAnchorPage = anchor;
        this.scheduleAutoPlay(detected.key);
      } else {
        if (!this.isThumbScrubbing) {
          this.lastAnnouncedCarolAnchorPage = anchor;
        }
        this.cancelAutoPlay();
      }
    } else if (!detected) {
      if (!this.isThumbScrubbing) {
        this.lastAnnouncedCarolAnchorPage = null;
      }
      this.cancelAutoPlay();
    }
  }

  cancelAutoPlay() {
    if (this.autoPlayTimer !== null) {
      clearTimeout(this.autoPlayTimer);
      this.autoPlayTimer = null;
    }
  }

  scheduleAutoPlay(musicalKey) {
    this.cancelAutoPlay();
    this.autoPlayTimer = setTimeout(() => {
      this.autoPlayTimer = null;
      const allowed = shouldAutoPlayTonicOnCarolChange({
        autoPlayOnCarolChange: this.prefs.autoPlayOnCarolChange,
        isPracticePanelOpen: this.isPracticePanelOpen,
        isPracticePlaying: this.practiceEngine.state.isPlaying,
        isThumbScrubbing: this.isThumbScrubbing,
      });
      if (!allowed) return;
      if (!this.synth.isAudioUnlocked()) return;

      this.synth.playTonic(musicalKey, this.prefs.tonicPlaybackMode, this.prefs.baseOctave);
      const desc = this.prefs.tonicPlaybackMode === 'ROOT_NOTE'
        ? `Root (${musicalKey.tonic.displayName}${this.prefs.baseOctave})`
        : `${musicalKey.displayName} arpeggio`;
      this.showToast(`Auto-played ${desc}`);
    }, 280);
  }

  // --- Tap-to-Play & Hold-to-Jump on Sheet Music ---

  handleNoteTap(pageIndex, nx, ny) {
    if (!this.doc?.isBundledDefault) return;
    const score = this.scoresByPage.get(pageIndex);
    if (!score) return;

    this.synth.unlock();
    const preferred = this.practiceEngine.state.enabledParts.size
      ? this.practiceEngine.state.enabledParts
      : new Set(VOICE_PART_ORDER);
    const note = score.findNearestNote(pageIndex, nx, ny, 792 / 612, 0.044, preferred);
    if (!note) return;

    this.synth.playTappedNote(note.midiNote);
    this.tappedNote = note;
    this.viewer.setHighlights(this.practiceEngine.state.soundingNotes, this.tappedNote);
    const tupletHint = note.isTriplet ? ' • triplet' : '';
    const label = `♪ ${note.part.displayName} • ${midiToLabel(note.midiNote)}${tupletHint}`;
    this.showToast(label);
    this.renderPracticeStatusLine();

    if (this.tappedNoteTimer) clearTimeout(this.tappedNoteTimer);
    this.tappedNoteTimer = setTimeout(() => {
      if (this.tappedNote?.id === note.id) {
        this.tappedNote = null;
        this.viewer.setHighlights(this.practiceEngine.state.soundingNotes, null);
        this.renderPracticeStatusLine();
      }
    }, 880);
  }

  handleNoteLongPress(pageIndex, nx, ny) {
    if (!this.doc?.isBundledDefault) return;
    const score = this.scoresByPage.get(pageIndex);
    if (!score) return;

    const note = score.findNearestNote(pageIndex, nx, ny);
    if (!note) return;

    this.synth.unlock();
    this.cancelAutoPlay();
    this.synth.cancelSequence();

    this.isPracticePanelOpen = true;
    this.isPianoPopupOpen = false;
    this.lastFollowedPlaybackBeat = -1;
    this.tappedNote = note;
    this.practiceEngine.loadScore(score);
    this.practiceEngine.seekToWrittenBeat(note.startBeat);
    this.synth.playTappedNote(note.midiNote);
    this.viewer.setHighlights(this.practiceEngine.state.soundingNotes, note);
    this.renderOverlayVisibility();
    this.syncPlaybackPaginationFollow(this.practiceEngine.getSnapshot(), { force: true, animate: true });
    this.showToast(`Jumped to ${note.part.displayName} • ${midiToLabel(note.midiNote)}`);

    if (this.tappedNoteTimer) clearTimeout(this.tappedNoteTimer);
    this.tappedNoteTimer = setTimeout(() => {
      if (this.tappedNote?.id === note.id) {
        this.tappedNote = null;
        this.viewer.setHighlights(this.practiceEngine.state.soundingNotes, null);
        this.renderPracticeStatusLine();
      }
    }, 950);
  }

  // --- Piano & Tonic Actions ---

  playCurrentRoot() {
    this.synth.unlock();
    const key = this.detectedKey?.key || createMusicalKey('C', 'MAJOR');
    this.synth.playRootNote(tonicMidiNote(key, this.prefs.baseOctave));
  }

  playCurrentArpeggio() {
    this.synth.unlock();
    const key = this.detectedKey?.key || createMusicalKey('C', 'MAJOR');
    this.synth.playTonicArpeggio(key, this.prefs.baseOctave);
  }

  playCurrentTonicWithPreferredMode() {
    this.synth.unlock();
    const key = this.detectedKey?.key || createMusicalKey('C', 'MAJOR');
    this.synth.playTonic(key, this.prefs.tonicPlaybackMode, this.prefs.baseOctave);
  }

  playStartingPitch(pc) {
    this.synth.unlock();
    this.synth.playRootNote(toMidiNote(pc, this.prefs.baseOctave));
  }

  stopAllPlayback() {
    this.cancelAutoPlay();
    this.practiceEngine.stopAndReleaseActiveVoices();
    this.synth.stopAll();
    this.syncWakeLock();
  }

  shiftOctave(delta) {
    this.prefs.baseOctave = Math.max(2, Math.min(5, this.prefs.baseOctave + delta));
    this.savePrefs();
    this.applyPrefsToUi();
  }

  selectManualKey(pc, mode) {
    if (!this.doc) return;
    const anchor = this.currentCarol ? this.currentCarol.startPageIndex : this.currentPageIndex;
    this.manualKeyOverrides.set(anchor, { tonicId: pc.id, modeId: mode.id });
    this.saveOverrides();
    this.applyStoredOverridesToDoc();
    this.rebuildThumbBar();
    this.isKeyPickerExpanded = false;
    this.refreshDetectedKey({ triggerAutoPlay: false });
    this.renderKeyPicker();
    this.syncThumbBarState({ scrollFilmstrip: false });
    this.playCurrentTonicWithPreferredMode();
  }

  resetManualKeyOverride() {
    if (!this.doc) return;
    const anchor = this.currentCarol ? this.currentCarol.startPageIndex : this.currentPageIndex;
    this.manualKeyOverrides.delete(anchor);
    this.saveOverrides();
    this.applyStoredOverridesToDoc();
    this.rebuildThumbBar();
    this.isKeyPickerExpanded = false;
    this.refreshDetectedKey({ triggerAutoPlay: false });
    this.renderKeyPicker();
    this.syncThumbBarState({ scrollFilmstrip: false });
  }

  // --- Single-Carol Repeat-Aware Dynamic Tap-to-Paginate & Practice Follow ---

  hasPaginatableTarget() {
    return Boolean(!this.doc || !this.doc.isBundledDefault || this.currentCarol);
  }

  isCameraPaginationActive() {
    const hasPracticeScore = Boolean(
      this.practiceEngine?.state?.carolId &&
      this.currentCarol &&
      this.practiceEngine.state.carolId === this.currentCarol.id
    );
    return Boolean(
      (this.isPaginationMode && this.hasPaginatableTarget()) ||
      (this.isPracticePanelOpen && this.isPracticeFollowPagination && hasPracticeScore)
    );
  }

  getCurrentPaginationStep() {
    return this.paginationSteps[this.paginationStepIndex] || null;
  }

  getEffectivePaginationZoom() {
    return this.prefs.paginationZoom != null
      ? clampPaginationZoom(this.prefs.paginationZoom)
      : defaultZoomForViewport(this.paginationViewportW, this.paginationViewportH);
  }

  rebuildPaginationSequence({ preservePosition = true, applyCamera = true, animateCamera = false } = {}) {
    if (!this.doc) {
      this.paginationSteps = [];
      this.paginationStepIndex = 0;
      return;
    }
    const prevStep = preservePosition ? this.getCurrentPaginationStep() : null;
    const score = this.doc.isBundledDefault && this.currentCarol
      ? (this.scoresByCarolId.get(this.currentCarol.id) || null)
      : null;
    this.paginationSteps = buildCarolPaginationSequence({
      carol: this.currentCarol,
      fallbackPageIndex: this.currentPageIndex,
      score,
      zoom: this.paginationZoom,
      viewportWidth: this.paginationViewportW,
      viewportHeight: this.paginationViewportH,
    });

    const snap = this.practiceEngine?.state;
    const hasScoreBeats = this.paginationSteps.some((s) => s.unfoldedEndBeat > s.unfoldedStartBeat);
    if (this.isPracticePanelOpen && snap?.carolId && snap.carolId === this.currentCarol?.id) {
      this.paginationStepIndex = findStepIndexForUnfoldedBeat(this.paginationSteps, snap.currentBeat);
    } else if (preservePosition && prevStep && prevStep.carolId === (this.currentCarol?.id || null)) {
      if (hasScoreBeats && prevStep.unfoldedEndBeat > prevStep.unfoldedStartBeat) {
        const midBeat = 0.5 * (prevStep.unfoldedStartBeat + prevStep.unfoldedEndBeat);
        this.paginationStepIndex = findStepIndexForUnfoldedBeat(this.paginationSteps, midBeat);
      } else {
        this.paginationStepIndex = findNearestStepIndex(
          this.paginationSteps,
          this.currentPageIndex,
          prevStep.focusX,
          prevStep.focusY,
          prevStep.sectionLabel,
          prevStep.systemStart
        );
      }
    } else {
      const firstOnPage = this.paginationSteps.findIndex((s) => s.pageIndex === this.currentPageIndex);
      this.paginationStepIndex = firstOnPage >= 0 ? firstOnPage : 0;
    }

    if (applyCamera && this.isCameraPaginationActive()) {
      this.viewer.setPaginationCamera(this.getCurrentPaginationStep(), this.paginationZoom, {
        animate: animateCamera,
      });
    }
    this.renderHeader();
    this.renderPaginationBar();
    this.renderPracticeFollowUi();
  }

  togglePaginationMode() {
    if (!this.doc) return;
    if (this.isPracticePanelOpen) {
      this.togglePracticeFollowPagination();
      return;
    }
    if (this.isPaginationMode) {
      this.closePaginationMode();
      return;
    }
    this.practiceEngine.pause();
    this.isPaginationMode = true;
    this.prefs.paginationModeEnabled = true;
    this.savePrefs();
    this.isPianoPopupOpen = false;
    this.isPracticePanelOpen = false;
    this.piano.releaseAllPointers();
    this.paginationPassNumber = 1;

    this.renderOverlayVisibility();

    const { availW, availH } = this.viewer.getAvailableViewportMetrics();
    this.paginationViewportW = availW;
    this.paginationViewportH = availH;
    this.paginationZoom = this.getEffectivePaginationZoom();
    this.rebuildPaginationSequence({ preservePosition: false, applyCamera: true, animateCamera: false });

    const aligned = this.getCurrentPaginationStep();
    if (aligned && aligned.pageIndex !== this.currentPageIndex) {
      this.goToPage(aligned.pageIndex, { triggerAutoPlay: false, fromPaginationStep: true });
    }
    this.syncWakeLock();
    const zoomPct = Math.round(this.paginationZoom * 100);
    const styleLabel = this.paginationScrollStyle === PAGINATION_SCROLL_STYLES.FAST_SMOOTH ? 'Smooth' : 'Snap';
    this.showToast(`Tap Flow ON (${zoomPct}% • ${styleLabel})`);
  }

  togglePaginationScrollStyle() {
    const next = this.paginationScrollStyle === PAGINATION_SCROLL_STYLES.FAST_SMOOTH
      ? PAGINATION_SCROLL_STYLES.INSTANT
      : PAGINATION_SCROLL_STYLES.FAST_SMOOTH;
    this.paginationScrollStyle = next;
    this.prefs.paginationScrollStyle = next;
    this.savePrefs();
    this.viewer.setPaginationScrollStyle(next);
    this.renderPaginationBar();
    this.renderPracticeFollowUi();
    this.showToast(
      next === PAGINATION_SCROLL_STYLES.FAST_SMOOTH
        ? 'Pagination scroll: Fast Smooth'
        : 'Pagination scroll: Instant Snap'
    );
  }

  togglePracticeFollowPagination() {
    const willFollow = !this.isCameraPaginationActive();
    this.isPracticeFollowPagination = willFollow;
    if (!willFollow) {
      this.isPaginationMode = false;
    }
    this.renderOverlayVisibility();
    if (willFollow) {
      const { availW, availH } = this.viewer.getAvailableViewportMetrics();
      this.paginationViewportW = availW;
      this.paginationViewportH = availH;
      this.paginationZoom = this.getEffectivePaginationZoom();
      this.rebuildPaginationSequence({ preservePosition: false, applyCamera: true, animateCamera: true });
      this.syncPlaybackPaginationFollow(this.practiceEngine.getSnapshot(), { force: true, animate: true });
    }
    this.renderPracticeFollowUi();
  }

  closePaginationMode() {
    if (!this.isPaginationMode) return;
    this.isPaginationMode = false;
    this.prefs.paginationModeEnabled = false;
    this.savePrefs();
    this.clearPaginationCue();
    this.renderHeader();
    this.renderOverlayVisibility();
    this.syncWakeLock();
  }

  handlePaginationViewportChanged(width, height) {
    if (width <= 10 || height <= 10) return;
    this.paginationViewportW = width;
    this.paginationViewportH = height;
    if (this.prefs.paginationZoom == null) {
      this.paginationZoom = defaultZoomForViewport(width, height);
    }
    if (this.doc) {
      this.rebuildPaginationSequence({
        preservePosition: true,
        applyCamera: this.isCameraPaginationActive(),
        animateCamera: false,
      });
    }
  }

  handlePaginationZoomPinchUpdate(newZoom) {
    this.paginationZoom = clampPaginationZoom(newZoom);
    this.renderPaginationBar();
    this.renderPracticeFollowUi();
  }

  handlePaginationCameraSettled(finalZoom, focusX, focusY, persistZoom) {
    const clamped = clampPaginationZoom(finalZoom);
    this.paginationZoom = clamped;
    if (persistZoom) {
      this.prefs.paginationZoom = clamped;
      this.savePrefs();
    }
    if (!this.doc) return;
    const prevStep = this.getCurrentPaginationStep();
    const score = this.doc.isBundledDefault && this.currentCarol
      ? (this.scoresByCarolId.get(this.currentCarol.id) || null)
      : null;
    this.paginationSteps = buildCarolPaginationSequence({
      carol: this.currentCarol,
      fallbackPageIndex: this.currentPageIndex,
      score,
      zoom: clamped,
      viewportWidth: this.paginationViewportW,
      viewportHeight: this.paginationViewportH,
    });
    const isPlayingActive = Boolean(
      this.isPracticePanelOpen &&
      this.practiceEngine?.state?.isPlaying &&
      this.practiceEngine.state.carolId === this.currentCarol?.id
    );
    if (isPlayingActive) {
      this.paginationStepIndex = findStepIndexForUnfoldedBeat(
        this.paginationSteps,
        this.practiceEngine.state.currentBeat
      );
      this.viewer.setPaginationCamera(this.getCurrentPaginationStep(), clamped, { animate: true });
    } else {
      this.paginationStepIndex = findNearestStepIndex(
        this.paginationSteps,
        this.currentPageIndex,
        focusX,
        focusY,
        prevStep?.sectionLabel || null,
        prevStep?.systemStart ?? null
      );
      this.viewer.activePaginationStep = this.getCurrentPaginationStep();
      this.viewer.paginationZoom = clamped;
      this.viewer.drawHighlights();
    }
    this.renderHeader();
    this.renderPaginationBar();
    this.renderPracticeFollowUi();
  }

  stepPaginationZoom(delta) {
    const nextZoom = stepZoomPreset(this.paginationZoom, delta);
    this.applyExplicitPaginationZoom(nextZoom);
  }

  togglePaginationDefaultZoom() {
    const nextZoom = this.paginationZoom > 1.25 ? MIN_PAGINATION_ZOOM : PHONE_DEFAULT_ZOOM;
    this.applyExplicitPaginationZoom(nextZoom);
  }

  applyExplicitPaginationZoom(targetZoom) {
    const clamped = clampPaginationZoom(targetZoom);
    this.paginationZoom = clamped;
    this.prefs.paginationZoom = clamped;
    this.savePrefs();
    this.rebuildPaginationSequence({
      preservePosition: true,
      applyCamera: this.isCameraPaginationActive(),
      animateCamera: true,
    });
  }

  syncPlaybackPaginationFollow(snap, { force = false, animate = true } = {}) {
    if (!snap || !snap.carolId || !this.currentCarol || snap.carolId !== this.currentCarol.id) return;
    if (!this.isCameraPaginationActive() || !this.paginationSteps.length) return;

    const beatChanged = Math.abs(snap.currentBeat - this.lastFollowedPlaybackBeat) > 0.01;
    if (!force && !snap.isPlaying && !beatChanged) return;
    this.lastFollowedPlaybackBeat = snap.currentBeat;

    const targetIdx = findStepIndexForUnfoldedBeat(this.paginationSteps, snap.currentBeat);
    if (!force && targetIdx === this.paginationStepIndex) return;

    const targetStep = this.paginationSteps[targetIdx];
    this.paginationStepIndex = targetIdx;
    if (snap.isPlaying && targetStep.isRepeatJump) {
      const pos = formatStepPositionLabel(targetStep);
      this.flashPaginationCue(1, true, `↩ Repeat • ${pos || `p.${targetStep.pageIndex + 1}`}`);
    }

    if (targetStep.pageIndex !== this.currentPageIndex) {
      const pageDiff = targetStep.pageIndex - this.currentPageIndex;
      const slideDir = Math.abs(pageDiff) === 1 ? Math.sign(pageDiff) : 0;
      this.goToPage(targetStep.pageIndex, {
        triggerAutoPlay: false,
        fromPaginationStep: true,
        slideDirection: slideDir,
      });
    } else {
      this.viewer.setPaginationCamera(targetStep, this.paginationZoom, { animate });
      this.renderHeader();
      this.renderPaginationBar();
      this.renderPracticeFollowUi();
    }
  }

  renderPracticeFollowUi() {
    if (!this.el.btnPracticeFollow) return;
    const active = this.isCameraPaginationActive();
    const isSmooth = this.paginationScrollStyle === PAGINATION_SCROLL_STYLES.FAST_SMOOTH;
    this.el.btnPracticeFollow.classList.toggle('is-active', active);
    this.el.btnPracticeFollow.setAttribute('aria-pressed', String(active));
    this.el.practiceFollowLabel.textContent = active ? 'Follow Flow' : 'Follow Off';
    this.el.practiceFlowZoomWrap.classList.toggle('is-hidden', !active);
    if (this.el.btnPracticeScrollStyle) {
      this.el.btnPracticeScrollStyle.classList.toggle('is-hidden', !active);
      this.el.btnPracticeScrollStyle.classList.toggle('is-smooth', isSmooth);
      this.el.btnPracticeScrollStyle.setAttribute('aria-pressed', String(isSmooth));
      this.el.btnPracticeScrollStyle.textContent = isSmooth ? 'Smooth' : 'Snap';
    }

    const step = this.getCurrentPaginationStep();
    if (active && step) {
      const pos = formatStepPositionLabel(step) || `p.${step.pageIndex + 1}`;
      this.el.practiceFlowStatus.textContent = `${step.carolStepNumber}/${step.carolStepCount} • ${pos}`;
    } else if (active) {
      this.el.practiceFlowStatus.textContent = 'Tracking score';
    } else {
      this.el.practiceFlowStatus.textContent = 'Full page';
    }

    const zoomPct = Math.round(this.paginationZoom * 100);
    this.el.btnPracticeZoomToggle.textContent = `${zoomPct}%`;
    this.el.btnPracticeZoomToggle.classList.toggle('is-magnified', this.paginationZoom > 1.08);
    this.el.btnPracticeZoomOut.disabled = this.paginationZoom <= MIN_PAGINATION_ZOOM + 0.04;
    this.el.btnPracticeZoomIn.disabled = this.paginationZoom >= MAX_PAGINATION_ZOOM - 0.04;
  }

  handleDirectionalStep(delta) {
    if (this.isPaginationMode && this.hasPaginatableTarget()) {
      this.stepPagination(delta);
    } else {
      this.goToPage(this.currentPageIndex + delta);
    }
  }

  handlePaginationTap(nx) {
    if (!this.isPaginationMode || !this.hasPaginatableTarget()) return;
    const delta = tapDirectionForNormalizedX(nx);
    this.stepPagination(delta);
  }

  stepPagination(delta) {
    if (!this.paginationSteps.length) return;
    const transition = nextStepInCarol(
      this.paginationStepIndex,
      this.paginationPassNumber,
      delta,
      this.paginationSteps.length
    );
    if (!transition) {
      this.showToast('Start of carol');
      return;
    }

    const targetStep = this.paginationSteps[transition.stepIndex];
    this.paginationStepIndex = transition.stepIndex;
    this.paginationPassNumber = transition.passNumber;
    const isForwardRepeatJump = transition.wrappedToStart || (delta > 0 && targetStep.isRepeatJump);

    let cueLabel = `p.${targetStep.pageIndex + 1}`;
    if (transition.wrappedToStart) {
      cueLabel = `↻ Repeat Carol • Pass ${transition.passNumber}`;
    } else if (delta > 0 && targetStep.isRepeatJump) {
      const pos = formatStepPositionLabel(targetStep);
      cueLabel = `↩ Repeat • ${pos || `p.${targetStep.pageIndex + 1}`}`;
    } else if (targetStep.sectionLabel) {
      cueLabel = targetStep.sectionLabel;
    } else {
      const pos = formatStepPositionLabel(targetStep);
      if (pos) cueLabel = pos;
    }
    this.flashPaginationCue(delta >= 0 ? 1 : -1, isForwardRepeatJump, cueLabel);

    if (targetStep.pageIndex !== this.currentPageIndex) {
      const pageDiff = targetStep.pageIndex - this.currentPageIndex;
      const slideDir = Math.abs(pageDiff) === 1 ? Math.sign(pageDiff) : 0;
      this.goToPage(targetStep.pageIndex, {
        triggerAutoPlay: false,
        fromPaginationStep: true,
        slideDirection: slideDir,
      });
    } else {
      this.viewer.setPaginationCamera(targetStep, this.paginationZoom, { animate: true });
      this.renderHeader();
      this.renderPaginationBar();
    }
  }

  clearPaginationCue() {
    if (this.tapCueTimer !== null) {
      clearTimeout(this.tapCueTimer);
      this.tapCueTimer = null;
    }
    this.el.stageTapCueLeft.classList.add('is-hidden');
    this.el.stageTapCueRight.classList.add('is-hidden');
    this.el.stageRepeatCue.classList.add('is-hidden');
  }

  flashPaginationCue(direction, isRepeatJump, label) {
    this.clearPaginationCue();
    if (isRepeatJump) {
      this.el.toastBanner.classList.add('is-hidden');
      this.el.stageRepeatCueText.textContent = label;
      this.el.stageRepeatCue.classList.remove('is-hidden');
    } else if (direction < 0) {
      this.el.stageTapCueLeft.classList.remove('is-hidden');
    } else {
      this.el.stageTapCueRight.classList.remove('is-hidden');
    }
    this.tapCueTimer = setTimeout(() => {
      this.clearPaginationCue();
    }, isRepeatJump ? 850 : 380);
  }

  renderPaginationBar() {
    const step = this.getCurrentPaginationStep();
    const canBack = Boolean(this.paginationSteps.length && (this.paginationStepIndex > 0 || this.paginationPassNumber > 1));
    const willWrap = Boolean(this.paginationSteps.length && this.paginationStepIndex >= this.paginationSteps.length - 1);
    const nextStep = this.paginationSteps.length
      ? (willWrap ? this.paginationSteps[0] : this.paginationSteps[this.paginationStepIndex + 1])
      : null;

    this.el.btnFlowPrev.disabled = !canBack;
    this.el.btnFlowNext.disabled = !step;

    const zoomPct = Math.round(this.paginationZoom * 100);
    this.el.btnFlowZoomToggle.textContent = `${zoomPct}%`;
    this.el.btnFlowZoomToggle.classList.toggle('is-magnified', this.paginationZoom > 1.08);
    this.el.btnFlowZoomOut.disabled = this.paginationZoom <= MIN_PAGINATION_ZOOM + 0.04;
    this.el.btnFlowZoomIn.disabled = this.paginationZoom >= MAX_PAGINATION_ZOOM - 0.04;

    if (this.el.btnFlowScrollStyle) {
      const isSmooth = this.paginationScrollStyle === PAGINATION_SCROLL_STYLES.FAST_SMOOTH;
      this.el.btnFlowScrollStyle.classList.toggle('is-smooth', isSmooth);
      this.el.btnFlowScrollStyle.setAttribute('aria-pressed', String(isSmooth));
      this.el.btnFlowScrollStyle.textContent = isSmooth ? 'Smooth' : 'Snap';
    }

    const nextIsRepeat = willWrap || Boolean(nextStep?.isRepeatJump);
    this.el.btnFlowNext.classList.toggle('flow-step-btn--repeat', nextIsRepeat);

    if (!step) return;

    const baseCounter = `${step.carolStepNumber}/${step.carolStepCount}`;
    this.el.flowStepCounter.textContent = this.paginationPassNumber > 1
      ? `${baseCounter} • ×${this.paginationPassNumber}`
      : baseCounter;

    const ctxLabel = formatStepContextLabel(step);
    const isRepeatCtx = step.isRepeatJump || (step.sectionLabel || '').toLowerCase() === 'repeat';
    const isEndingCtx = (step.sectionLabel || '').toLowerCase().includes('ending');

    if (ctxLabel) {
      this.el.flowContextBadge.textContent = step.isRepeatJump && !ctxLabel.startsWith('↩')
        ? `↩ ${ctxLabel}`
        : ctxLabel;
      this.el.flowContextBadge.classList.remove('is-hidden');
      this.el.flowContextBadge.classList.toggle('flow-context-badge--repeat', isRepeatCtx);
      this.el.flowContextBadge.classList.toggle('flow-context-badge--ending', !isRepeatCtx && isEndingCtx);
      this.el.flowTapHint.classList.add('is-hidden');
    } else {
      this.el.flowContextBadge.classList.add('is-hidden');
      this.el.flowTapHint.textContent = 'Loops carol';
      this.el.flowTapHint.classList.remove('is-hidden');
    }

    this.el.flowNextPreview.textContent = willWrap
      ? 'Next: ↻ Repeat Carol'
      : nextStep
        ? `Next: ${formatStepPreviewLabel(nextStep, step.pageIndex)}`
        : 'Tap right → next';
    this.el.flowNextPreview.classList.toggle('is-repeat', nextIsRepeat);
  }

  // --- Quick-Thumb Carol Browser ---

  toggleThumbBar() {
    if (!this.doc?.carols?.length) return;
    this.isThumbBarOpen = !this.isThumbBarOpen;
    if (!this.isThumbBarOpen) {
      this.cancelThumbScrubVisuals();
    }
    this.renderOverlayVisibility();
    if (this.isThumbBarOpen) {
      this.syncThumbBarState({ scrollFilmstrip: true, instant: true });
    }
  }

  closeThumbBar() {
    if (!this.isThumbBarOpen) return;
    this.isThumbBarOpen = false;
    this.cancelThumbScrubVisuals();
    this.renderOverlayVisibility();
  }

  cancelThumbScrubVisuals() {
    this.isThumbScrubbing = false;
    this.thumbPreviewCarol = null;
    this.preScrubAnchorPage = null;
    this.el.thumbCallout.classList.add('is-hidden');
  }

  jumpToAdjacentCarol(delta) {
    if (!this.doc?.carols?.length) return;
    const target = adjacentCarol(this.doc.carols, this.currentPageIndex, delta);
    if (!target) return;
    this.goToPage(target.startPageIndex, { triggerAutoPlay: true, forceNewCarol: true });
  }

  jumpToLetter(letter) {
    if (!this.doc?.carols?.length) return;
    const activeId = this.thumbPreviewCarol?.id || this.currentCarol?.id || null;
    const target = nextCarolForLetter(this.doc.carols, activeId, letter);
    if (!target) return;
    const groupPos = letterGroupPosition(this.doc.carols, target);
    if (groupPos && groupPos.total > 1) {
      this.showToast(`${letter.toUpperCase()} (${groupPos.position}/${groupPos.total}) • ${target.title}`);
    }
    this.goToPage(target.startPageIndex, { triggerAutoPlay: true, forceNewCarol: true });
  }

  handleThumbScrubInput(index) {
    const carols = this.doc?.carols;
    if (!carols || !carols.length) return;
    const clamped = Math.max(0, Math.min(carols.length - 1, Math.round(index)));
    const carol = carols[clamped];
    if (!carol) return;

    if (!this.isThumbScrubbing) {
      this.preScrubAnchorPage = this.currentCarol ? this.currentCarol.startPageIndex : this.lastAnnouncedCarolAnchorPage;
      this.cancelAutoPlay();
      this.synth.cancelSequence();
      this.el.toastBanner.classList.add('is-hidden');
    }

    this.isThumbScrubbing = true;
    this.thumbPreviewCarol = carol;
    this.renderThumbCallout(carol, clamped, carols.length);

    if (this.currentPageIndex !== carol.startPageIndex) {
      this.goToPage(carol.startPageIndex, { triggerAutoPlay: false });
    } else {
      this.syncThumbBarState({ scrollFilmstrip: true, instant: true });
    }
  }

  handleThumbScrubCommit() {
    if (!this.isThumbScrubbing) return;
    const carol = this.thumbPreviewCarol;
    const startedAnchor = this.preScrubAnchorPage;
    this.cancelThumbScrubVisuals();
    if (!carol) return;

    if (carol.startPageIndex !== startedAnchor) {
      this.lastAnnouncedCarolAnchorPage = null;
    }
    if (this.currentPageIndex !== carol.startPageIndex) {
      this.goToPage(carol.startPageIndex, { triggerAutoPlay: true });
    } else {
      this.refreshDetectedKey({ triggerAutoPlay: true });
      this.syncThumbBarState({ scrollFilmstrip: true, instant: false });
    }
  }

  renderThumbCallout(carol, index, total) {
    const letter = indexLetter(carol.title);
    const pageLabel = carol.endPageIndex > carol.startPageIndex
      ? `p.${carol.startPageIndex + 1}–${carol.endPageIndex + 1}`
      : `p.${carol.startPageIndex + 1}`;
    const keyShort = carol.detectedKey?.key?.shortName;

    if (this.doc?.isBundledDefault) {
      this.el.thumbCalloutImg.src = carolThumbnailUrl(carol);
      this.el.thumbCalloutImg.alt = carol.title;
      this.el.thumbCalloutImg.classList.remove('is-hidden');
    } else {
      this.el.thumbCalloutImg.classList.add('is-hidden');
    }

    this.el.thumbCalloutLetter.textContent = letter;
    this.el.thumbCalloutMeta.textContent = `#${carol.songNumber} • ${index + 1} of ${total} • ${pageLabel}`;
    if (keyShort) {
      this.el.thumbCalloutKey.textContent = `♪ ${keyShort}`;
      this.el.thumbCalloutKey.classList.remove('is-hidden');
    } else {
      this.el.thumbCalloutKey.classList.add('is-hidden');
    }
    this.el.thumbCalloutTitle.textContent = carol.title;
    this.el.thumbCallout.classList.remove('is-hidden');
  }

  rebuildThumbBar() {
    const carols = this.doc?.carols || [];
    const isBundled = Boolean(this.doc?.isBundledDefault);
    this.el.thumbScrubber.max = String(Math.max(0, carols.length - 1));
    this.el.thumbScrubber.disabled = carols.length <= 1;

    // Smart A–Z quick-jump rail
    this.el.thumbLetterRail.innerHTML = '';
    const letterFrag = document.createDocumentFragment();
    if (isBundled) {
      const tocBtn = document.createElement('button');
      tocBtn.type = 'button';
      tocBtn.className = 'thumb-letter-btn thumb-letter-btn--toc';
      tocBtn.dataset.special = 'toc';
      tocBtn.textContent = 'TOC';
      tocBtn.title = 'Jump to Table of Contents (p.2)';
      tocBtn.addEventListener('click', () => {
        this.goToPage(1, { triggerAutoPlay: false });
      });
      letterFrag.appendChild(tocBtn);
    }

    const letters = availableLetters(carols);
    for (const letter of letters) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'thumb-letter-btn';
      btn.dataset.letter = letter;
      btn.textContent = letter;
      btn.title = `Jump to ${letter} carols (tap again to cycle)`;
      btn.addEventListener('click', () => this.jumpToLetter(letter));
      letterFrag.appendChild(btn);
    }
    this.el.thumbLetterRail.appendChild(letterFrag);

    // Synchronized horizontal carol filmstrip with miniature sheet thumbnails
    this.el.thumbFilmstrip.innerHTML = '';
    this.thumbFilmstripCards.clear();
    const cardFrag = document.createDocumentFragment();
    for (const carol of carols) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'thumb-card';
      card.dataset.carolId = carol.id;
      card.setAttribute('role', 'option');
      card.setAttribute('aria-selected', 'false');

      const keyShort = carol.detectedKey?.key?.shortName;
      const pageLabel = carol.endPageIndex > carol.startPageIndex
        ? `p.${carol.startPageIndex + 1}–${carol.endPageIndex + 1}`
        : `p.${carol.startPageIndex + 1}`;
      const thumbImgHtml = isBundled
        ? `<img class="thumb-card__img" src="${carolThumbnailUrl(carol)}" alt="" loading="lazy" decoding="async" />`
        : '';

      card.innerHTML = `
        ${thumbImgHtml}
        <span class="thumb-card__body">
          <span class="thumb-card__top">
            <span class="thumb-card__num">#${carol.songNumber}</span>
            ${keyShort ? `<span class="thumb-card__key">♪ ${this.escapeHtml(keyShort)}</span>` : ''}
            <span class="thumb-card__page">${pageLabel}</span>
          </span>
          <span class="thumb-card__title">${this.escapeHtml(carol.title)}</span>
        </span>
      `;
      card.addEventListener('click', () => {
        this.goToPage(carol.startPageIndex, { triggerAutoPlay: true, forceNewCarol: true });
      });
      this.thumbFilmstripCards.set(carol.id, card);
      cardFrag.appendChild(card);
    }
    this.el.thumbFilmstrip.appendChild(cardFrag);
  }

  syncThumbBarState({ scrollFilmstrip = true, instant = false } = {}) {
    const carols = this.doc?.carols || [];
    if (!carols.length) return;

    const activeCarol = this.thumbPreviewCarol || this.currentCarol;
    const activeIdx = activeCarol
      ? carols.findIndex((c) => c.id === activeCarol.id)
      : -1;
    const scrubberIdx = activeIdx >= 0
      ? activeIdx
      : scrubberIndexForPage(carols, this.currentPageIndex);

    if (!this.isThumbScrubbing) {
      this.el.thumbScrubber.value = String(scrubberIdx);
    }

    const hasPrev = Boolean(adjacentCarol(carols, this.currentPageIndex, -1));
    const hasNext = Boolean(adjacentCarol(carols, this.currentPageIndex, +1));
    this.el.btnPrevCarol.disabled = !hasPrev;
    this.el.btnNextCarol.disabled = !hasNext;

    let posText = `p.${this.currentPageIndex + 1}`;
    if (activeIdx >= 0) {
      posText = `${activeIdx + 1}/${carols.length}`;
    } else if (this.doc.isBundledDefault && this.currentPageIndex === 0) {
      posText = 'Cover';
    } else if (this.doc.isBundledDefault && this.currentPageIndex === 1) {
      posText = 'TOC';
    }
    this.el.thumbPositionBadge.textContent = posText;

    const activeLetter = activeCarol ? indexLetter(activeCarol.title) : null;
    const isTocActive = !activeCarol && this.doc.isBundledDefault && this.currentPageIndex === 1;
    for (const btn of this.el.thumbLetterRail.querySelectorAll('.thumb-letter-btn')) {
      if (btn.dataset.special === 'toc') {
        btn.classList.toggle('is-active', isTocActive);
      } else {
        btn.classList.toggle('is-active', btn.dataset.letter === activeLetter);
      }
    }

    let activeCardEl = null;
    for (const [id, el] of this.thumbFilmstripCards.entries()) {
      const isSelected = Boolean(activeCarol && id === activeCarol.id);
      el.classList.toggle('is-active', isSelected);
      el.setAttribute('aria-selected', String(isSelected));
      if (isSelected) activeCardEl = el;
    }

    if (scrollFilmstrip && this.isThumbBarOpen && activeCardEl) {
      activeCardEl.scrollIntoView({
        behavior: instant ? 'auto' : 'smooth',
        inline: 'center',
        block: 'nearest',
      });
    }
  }

  // --- Overlay Panel Toggles ---

  togglePracticePanel() {
    const willOpen = !this.isPracticePanelOpen;
    if (!willOpen) {
      this.practiceEngine.pause();
    } else {
      this.cancelAutoPlay();
      this.synth.cancelSequence();
      this.isPianoPopupOpen = false;
      this.lastFollowedPlaybackBeat = -1;
    }
    this.isPracticePanelOpen = willOpen;
    this.renderOverlayVisibility();
    if (willOpen && this.isCameraPaginationActive()) {
      const { availW, availH } = this.viewer.getAvailableViewportMetrics();
      this.paginationViewportW = availW;
      this.paginationViewportH = availH;
      this.paginationZoom = this.getEffectivePaginationZoom();
      this.rebuildPaginationSequence({ preservePosition: false, applyCamera: true, animateCamera: true });
      this.syncPlaybackPaginationFollow(this.practiceEngine.getSnapshot(), { force: true, animate: true });
    }
  }

  closePracticePanel() {
    this.practiceEngine.pause();
    this.isPracticePanelOpen = false;
    this.renderOverlayVisibility();
  }

  togglePianoPopup() {
    this.setPianoPopupOpen(!this.isPianoPopupOpen);
  }

  setPianoPopupOpen(open) {
    if (open) {
      this.practiceEngine.pause();
      this.isPracticePanelOpen = false;
    } else {
      this.piano.releaseAllPointers();
    }
    this.isPianoPopupOpen = open;
    this.renderOverlayVisibility();
  }

  // --- Search Modal & External PDF ---

  openSearch() {
    this.isSearchOpen = true;
    this.el.searchModal.classList.remove('is-hidden');
    this.el.searchModalSub.textContent = this.doc
      ? `${this.doc.title} • ${this.doc.carols.length ? `${this.doc.carols.length} Carols` : `${this.doc.pageCount} Pages`}`
      : 'Songbook';
    this.el.btnRestoreBundled.classList.toggle('is-hidden', Boolean(this.doc?.isBundledDefault));
    this.el.btnJumpCover.classList.toggle('is-hidden', !this.doc?.isBundledDefault);
    this.el.btnJumpToc.classList.toggle('is-hidden', !this.doc?.isBundledDefault);
    this.renderSearchResults();
    setTimeout(() => this.el.searchInput.focus(), 20);
  }

  closeSearch() {
    this.isSearchOpen = false;
    this.el.searchModal.classList.add('is-hidden');
  }

  setSearchKeyFilter(semitone) {
    this.selectedKeyFilter = semitone;
    for (const btn of this.el.searchKeyFilters.querySelectorAll('.key-filter-chip')) {
      const val = btn.dataset.semitone === '' ? null : Number(btn.dataset.semitone);
      btn.classList.toggle('is-active', val === semitone);
    }
    this.renderSearchResults();
  }

  async openExternalPdf(file) {
    this.closeSearch();
    this.practiceEngine.stopAndReleaseActiveVoices();
    this.showToast(`Opening ${file.name}…`);
    try {
      const meta = await this.viewer.loadExternalPdfFile(file);
      this.externalPageKeys.clear();
      this.doc = {
        title: meta.title,
        pageCount: meta.pageCount,
        isBundledDefault: false,
        carols: Array.from({ length: meta.pageCount }, (_, i) => ({
          id: `ext_p_${i}`,
          songNumber: i + 1,
          title: `${meta.title} — Page ${i + 1}`,
          aliases: [],
          credit: '',
          startPageIndex: i,
          endPageIndex: i,
          searchText: '',
          defaultDetectedKey: null,
          detectedKey: null,
        })),
      };
      this.lastAnnouncedCarolAnchorPage = null;
      this.rebuildPaginationSequence({ preservePosition: false });
      this.rebuildThumbBar();
      this.goToPage(0, { triggerAutoPlay: false });
      this.showToast(`Loaded ${meta.title} (${meta.pageCount} pages)`);
    } catch (err) {
      this.showToast(err.message || 'Unable to open PDF file');
    }
  }

  restoreBundledSongbook() {
    if (!this.bundledDoc) return;
    this.closeSearch();
    this.doc = this.bundledDoc;
    this.applyStoredOverridesToDoc();
    this.viewer.useBundledSongbook(this.doc.pageCount);
    this.lastAnnouncedCarolAnchorPage = null;
    this.rebuildPaginationSequence({ preservePosition: false });
    this.rebuildThumbBar();
    this.goToPage(0, { triggerAutoPlay: false });
    this.showToast('Restored CafeCarols2026.pdf');
  }

  // --- Rendering Helpers ---

  renderHeader() {
    if (!this.doc) return;
    const total = this.doc.pageCount;
    let title = this.doc.title;
    if (this.currentCarol) {
      title = this.currentCarol.title;
    } else if (this.doc.isBundledDefault && this.currentPageIndex === 0) {
      title = 'Café Carolers';
    } else if (this.doc.isBundledDefault && this.currentPageIndex === 1) {
      title = 'Table of Contents';
    }

    this.el.carolTitle.textContent = title;
    const songPrefix = this.currentCarol && this.doc.isBundledDefault ? `#${this.currentCarol.songNumber} • ` : '';
    this.el.pageSubtitle.textContent = `${songPrefix}p.${this.currentPageIndex + 1}/${total}`;

    const flowArrowsActive = this.isPaginationMode && this.hasPaginatableTarget() && !this.isPracticePanelOpen;
    const atStart = flowArrowsActive
      ? !(this.paginationSteps.length && (this.paginationStepIndex > 0 || this.paginationPassNumber > 1))
      : this.currentPageIndex <= 0;
    const atEnd = flowArrowsActive
      ? !this.paginationSteps.length
      : this.currentPageIndex >= total - 1;
    this.el.btnPrevPage.disabled = atStart;
    this.el.btnNextPage.disabled = atEnd;
    this.el.btnStagePrev.disabled = atStart;
    this.el.btnStageNext.disabled = atEnd;
  }

  renderKeyUi() {
    const det = this.detectedKey;
    const key = det?.key || null;

    // Topbar chip
    if (key) {
      this.el.topbarKeyChip.textContent = `♪ ${key.shortName}`;
      this.el.topbarKeyChip.classList.remove('is-hidden');
      this.el.fabQuickKeyLabel.textContent = key.displayName;
      this.el.fabQuickKey.classList.remove('is-hidden');
    } else {
      this.el.topbarKeyChip.classList.add('is-hidden');
      this.el.fabQuickKey.classList.add('is-hidden');
    }

    // Piano header key pill + auto-scroll keyboard to reflect current key signature
    this.el.pianoKeyName.textContent = key ? key.displayName : 'C Major (Default)';
    this.el.pianoKeySource.textContent = det ? `${det.sourceLabel} • Tap to change` : 'Tap to choose key';
    const anchor = this.currentCarol ? this.currentCarol.startPageIndex : this.currentPageIndex;
    const keySigToken = key ? `${anchor}:${key.tonic.id}:${key.mode.id}` : null;
    const shouldAutoScroll = Boolean(keySigToken && keySigToken !== this.lastAutoScrolledKeySig);
    if (shouldAutoScroll) {
      this.lastAutoScrolledKeySig = keySigToken;
    }
    this.piano.setDetectedKey(key, { autoScroll: shouldAutoScroll });

    // Extra starting / pickup pitches when different from tonic
    const extraPitches = (det?.startingPitches || []).filter(
      (pc) => !key || pc.semitone !== key.tonic.semitone
    );
    if (extraPitches.length) {
      this.el.startingPitchesRow.innerHTML = '<span class="pickup-label">Starting pitch:</span>';
      for (const pc of extraPitches) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pickup-btn';
        btn.textContent = `♪ ${pc.displayName}`;
        btn.addEventListener('click', () => this.playStartingPitch(pc));
        this.el.startingPitchesRow.appendChild(btn);
      }
      this.el.startingPitchesRow.classList.remove('is-hidden');
    } else {
      this.el.startingPitchesRow.classList.add('is-hidden');
    }
  }

  renderKeyPicker() {
    this.el.keyPickerDrawer.classList.toggle('is-hidden', !this.isKeyPickerExpanded);
    this.el.btnKeyPicker.setAttribute('aria-expanded', String(this.isKeyPickerExpanded));
    this.el.btnModeMajor.classList.toggle('is-active', this.pickerMode.id === 'MAJOR');
    this.el.btnModeMinor.classList.toggle('is-active', this.pickerMode.id === 'MINOR');

    const activeSemi = this.detectedKey?.key?.tonic?.semitone;
    const activeModeId = this.detectedKey?.key?.mode?.id;
    for (const btn of this.el.keyPickerGrid.querySelectorAll('.key-option-btn')) {
      const semi = Number(btn.dataset.semitone);
      const isSelected = semi === activeSemi && this.pickerMode.id === activeModeId;
      btn.classList.toggle('is-selected', isSelected);
      btn.textContent = `${PITCH_CLASSES[semi].displayName}${this.pickerMode.shortSuffix}`;
    }
  }

  renderOverlayVisibility() {
    const showPractice = this.isPracticePanelOpen;
    const showPiano = this.isPianoPopupOpen && !this.isPracticePanelOpen;
    const hasTarget = this.hasPaginatableTarget();
    const showPaginationBar = this.isPaginationMode && hasTarget && !showPractice && !showPiano;
    const showLaunchers = !showPractice && !showPiano && !showPaginationBar;
    const cameraActive = this.isCameraPaginationActive();
    const enableTapToTurn = this.isPaginationMode && hasTarget && !showPractice;

    this.el.practicePanel.classList.toggle('is-hidden', !showPractice);
    this.el.pianoPopup.classList.toggle('is-hidden', !showPiano);
    this.el.paginationBar.classList.toggle('is-hidden', !showPaginationBar);
    this.el.floatingLaunchers.classList.toggle('is-hidden', !showLaunchers);
    this.el.stage.classList.toggle('has-pagination-bar', showPaginationBar);

    const applyPracticeClearance = showPractice && cameraActive;
    this.el.stage.classList.toggle('has-practice-panel', applyPracticeClearance);
    if (applyPracticeClearance) {
      const panelH = this.el.practicePanel.offsetHeight || 225;
      this.el.stage.style.setProperty('--practice-panel-clearance', `${panelH + 22}px`);
    } else {
      this.el.stage.style.removeProperty('--practice-panel-clearance');
    }

    const applyPianoClearance = showPiano && cameraActive;
    this.el.stage.classList.toggle('has-piano-popup', applyPianoClearance);
    if (applyPianoClearance) {
      const pianoH = this.el.pianoPopup.offsetHeight || 225;
      this.el.stage.style.setProperty('--piano-popup-clearance', `${pianoH + 22}px`);
    } else {
      this.el.stage.style.removeProperty('--piano-popup-clearance');
    }

    this.viewer.setPaginationMode(cameraActive, { enableTapToTurn });

    this.el.pianoBody.classList.toggle('is-hidden', !this.isPianoExpanded);
    this.el.iconPianoCollapse.querySelector('path').setAttribute(
      'd',
      this.isPianoExpanded ? CHEVRON_DOWN_PATH : CHEVRON_UP_PATH
    );

    const flowBtnActive = showPractice ? cameraActive : this.isPaginationMode;
    this.el.btnTogglePaginate.classList.toggle('is-active', flowBtnActive);
    this.el.btnTogglePaginate.setAttribute('aria-pressed', String(flowBtnActive));
    this.el.btnTogglePractice.classList.toggle('toolbar-btn--practice-active', showPractice);
    this.el.btnTogglePractice.setAttribute('aria-pressed', String(showPractice));
    this.el.btnTogglePiano.classList.toggle('is-active', showPiano);
    this.el.btnTogglePiano.setAttribute('aria-pressed', String(showPiano));

    const showThumb = this.isThumbBarOpen && Boolean(this.doc?.carols?.length);
    this.el.thumbBar.classList.toggle('is-hidden', !showThumb);
    this.el.btnToggleThumb.classList.toggle('is-active', showThumb);
    this.el.btnToggleThumb.setAttribute('aria-pressed', String(showThumb));

    if (showPaginationBar) {
      this.renderPaginationBar();
      this.viewer.applyPaginationCamera(false);
    }
    if (showPractice) {
      this.renderPracticeFollowUi();
    }
  }

  renderPracticeStatusLine(snap = this.practiceEngine.getSnapshot()) {
    const hasScore = Boolean(snap.carolId && snap.totalBeats > 0);
    if (this.tappedNote) {
      const tupletHint = this.tappedNote.isTriplet ? ' • triplet' : '';
      this.el.practiceStatusLine.textContent = `♪ ${this.tappedNote.part.displayName} • ${midiToLabel(this.tappedNote.midiNote)}${tupletHint}`;
      this.el.practiceStatusLine.style.color = this.tappedNote.part.color;
    } else if (!hasScore) {
      this.el.practiceStatusLine.textContent = 'Switch to any carol in CafeCarols2026 to practice';
      this.el.practiceStatusLine.style.color = '';
    } else {
      this.el.practiceStatusLine.textContent = snap.hasRepeats
        ? 'Repeats & endings active • Tap note to hear • Right-click/hold to jump'
        : 'Tap any note to hear • Right-click or hold note to jump';
      this.el.practiceStatusLine.style.color = '';
    }
  }

  renderPracticeState(snap) {
    this.syncWakeLock();
    const hasScore = Boolean(snap.carolId && snap.totalBeats > 0);

    // Auto-follow pagination windows (including repeats, endings, and multi-page carol turns!)
    if (this.isCameraPaginationActive() && this.paginationSteps.length && snap.carolId === this.currentCarol?.id) {
      this.syncPlaybackPaginationFollow(snap, { force: false, animate: true });
    } else if (
      snap.isPlaying &&
      snap.activePageIndex !== null &&
      snap.activePageIndex !== this.currentPageIndex &&
      this.currentCarol &&
      snap.activePageIndex >= this.currentCarol.startPageIndex &&
      snap.activePageIndex <= this.currentCarol.endPageIndex
    ) {
      this.currentPageIndex = snap.activePageIndex;
      this.viewer.showPage(snap.activePageIndex);
      this.renderHeader();
    }

    // Update live SATB highlights on sheet music canvas
    this.viewer.setHighlights(snap.soundingNotes, this.tappedNote);

    this.el.btnPracticePlay.disabled = !hasScore;
    this.el.btnPracticeRestart.disabled = !hasScore;
    this.el.practiceControlsBody.classList.toggle('is-hidden', !hasScore);

    this.el.iconPracticePlay.querySelector('path').setAttribute(
      'd',
      snap.isPlaying ? PAUSE_ICON_PATH : PLAY_ICON_PATH
    );
    this.el.btnPracticePlay.setAttribute(
      'aria-label',
      snap.isPlaying ? 'Pause practice playback' : 'Play practice playback'
    );

    this.el.practiceHeading.textContent = hasScore ? 'Practice Mode' : 'Select a Carol to Practice';
    if (hasScore && snap.currentSectionLabel) {
      this.el.practiceSectionBadge.textContent = snap.currentSectionLabel;
      this.el.practiceSectionBadge.classList.remove('is-hidden');
    } else {
      this.el.practiceSectionBadge.classList.add('is-hidden');
    }
    this.el.practiceTripletBadge.classList.toggle('is-hidden', !(hasScore && snap.isPlayingTriplet));

    this.renderPracticeStatusLine(snap);

    this.el.practiceTimeReadout.textContent = hasScore
      ? `${formatTime(snap.elapsedSeconds)} / ${formatTime(snap.totalSeconds)}`
      : '';

    if (!this.isScrubbing) {
      this.el.practiceScrubber.value = String(Math.round(snap.progress * 1000));
    }

    // SATB voice buttons
    this.el.btnPartsAll.classList.toggle('is-active', snap.allPartsEnabled);
    for (const btn of this.el.satbToggles.querySelectorAll('.part-pill')) {
      const code = btn.dataset.part;
      const available = snap.availableParts.includes(code);
      btn.disabled = !available;
      btn.classList.toggle('is-active', available && snap.enabledParts.has(code));
    }

    // Tempo readout & slider
    const pct = Math.round(snap.tempoMultiplier * 100);
    this.el.tempoBpmReadout.textContent = `${snap.effectiveBpm} BPM`;
    this.el.tempoSlider.value = String(pct);
    this.el.btnTempoReset.textContent = `${pct}%`;
  }

  renderSearchResults() {
    if (!this.doc) return;
    const results = searchCarols(this.doc.carols, this.searchQuery, this.selectedKeyFilter);
    this.el.searchResultsList.innerHTML = '';

    if (!results.length) {
      this.el.searchResultsList.innerHTML = '<div class="search-empty">No matching carols found. Try another title, lyric, key, or song number.</div>';
      return;
    }

    const frag = document.createDocumentFragment();
    for (const res of results) {
      const carol = res.carol;
      const isCurrent = this.currentCarol?.id === carol.id;
      const score = this.scoresByCarolId.get(carol.id);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `search-item${isCurrent ? ' is-current' : ''}`;
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', String(isCurrent));

      const metaParts = [];
      if (res.matchBadge && res.matchedSnippet) {
        metaParts.push(`<span class="search-item__badge">${this.escapeHtml(res.matchBadge)}</span>`);
        metaParts.push(`<span>${this.escapeHtml(res.matchedSnippet)}</span>`);
      } else if (carol.credit) {
        metaParts.push(`<span>${this.escapeHtml(carol.credit)}</span>`);
      }
      if (score?.hasRepeats) {
        metaParts.push('<span class="search-item__badge">Repeats</span>');
      }

      const keyShort = carol.detectedKey?.key?.shortName;
      btn.innerHTML = `
        <span class="search-item__num">${carol.songNumber}</span>
        <span class="search-item__body">
          <div class="search-item__title">${this.escapeHtml(carol.title)}</div>
          <div class="search-item__meta">${metaParts.join('')}</div>
        </span>
        <span class="search-item__right">
          ${keyShort ? `<span class="search-item__key">${this.escapeHtml(keyShort)}</span>` : ''}
          <span class="search-item__page">p.${carol.startPageIndex + 1}</span>
        </span>
      `;

      btn.addEventListener('click', () => {
        this.closeSearch();
        this.goToPage(carol.startPageIndex, { triggerAutoPlay: true, forceNewCarol: true });
      });
      frag.appendChild(btn);
    }

    this.el.searchResultsList.appendChild(frag);
  }

  showToast(message) {
    this.el.toastBannerText.textContent = message;
    this.el.toastBanner.classList.remove('is-hidden');
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.el.toastBanner.classList.add('is-hidden');
    }, 2200);
  }

  handleGlobalKeyDown(e) {
    const tag = e.target?.tagName;
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || e.target?.isContentEditable;

    // Cmd/Ctrl+K always opens Search
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (this.isSearchOpen) this.closeSearch();
      else this.openSearch();
      return;
    }

    if (e.key === 'Escape') {
      if (this.isSearchOpen) {
        this.closeSearch();
      } else if (this.isKeyPickerExpanded) {
        this.isKeyPickerExpanded = false;
        this.renderKeyPicker();
      } else if (this.isThumbBarOpen) {
        this.closeThumbBar();
      } else if (this.isPaginationMode) {
        this.closePaginationMode();
      }
      return;
    }

    if (isTyping || this.isSearchOpen) return;

    // Computer-keyboard piano playing when Piano Popup is open & expanded!
    if (this.isPianoPopupOpen && this.isPianoExpanded && !this.isPracticePanelOpen) {
      if (this.piano.handleComputerKeyDown(e)) {
        e.preventDefault();
        return;
      }
    }

    switch (e.key) {
      case 'ArrowLeft':
      case 'PageUp':
        e.preventDefault();
        this.handleDirectionalStep(-1);
        break;
      case 'ArrowRight':
      case 'PageDown':
        e.preventDefault();
        this.handleDirectionalStep(+1);
        break;
      case 'f':
      case 'F':
        e.preventDefault();
        this.togglePaginationMode();
        break;
      case '[':
        e.preventDefault();
        this.jumpToAdjacentCarol(-1);
        break;
      case ']':
        e.preventDefault();
        this.jumpToAdjacentCarol(+1);
        break;
      case 'b':
      case 'B':
        e.preventDefault();
        this.toggleThumbBar();
        break;
      case '/':
        e.preventDefault();
        this.openSearch();
        break;
      case ' ':
        e.preventDefault();
        if (this.isPracticePanelOpen) {
          this.cancelAutoPlay();
          this.synth.cancelSequence();
          this.practiceEngine.togglePlayPause();
        } else if (this.isPaginationMode && this.hasPaginatableTarget() && !this.isPianoPopupOpen) {
          this.stepPagination(+1);
        } else {
          this.playCurrentTonicWithPreferredMode();
        }
        break;
      case 'p':
      case 'P':
        e.preventDefault();
        this.togglePracticePanel();
        break;
      case 'k':
      case 'K':
        e.preventDefault();
        this.togglePianoPopup();
        break;
      default:
        break;
    }
  }

  escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  registerServiceWorker() {
    if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__cafeCarolersApp = new CafeCarolersWebApp();
});
