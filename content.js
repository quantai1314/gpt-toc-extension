// Shigang — ChatGPT conversation outline. Based on the MIT upstream project.
const MIN_SIDEBAR_WIDTH = 220;
const DEFAULT_SIDEBAR_WIDTH = 300;
const MAX_SIDEBAR_WIDTH = 420;

// Tag and attribute allow-lists for renderInlineContent; shared across calls.
const INLINE_TAGS = new Set(['strong', 'b', 'em', 'i', 'code', 's', 'del', 'sub', 'sup', 'br']);
const SKIPPED_TAGS = new Set(['script', 'style', 'iframe', 'object', 'embed', 'img',
  'svg', 'button', 'input', 'textarea', 'select', 'annotation', 'annotation-xml']);
const MATH_TAGS = new Set(['math', 'semantics', 'mrow', 'mi', 'mn', 'mo', 'mtext',
  'mspace', 'mfrac', 'msup', 'msub', 'msubsup', 'msqrt', 'mroot', 'mover', 'munder',
  'munderover', 'mtable', 'mtr', 'mtd', 'menclose', 'mpadded', 'mphantom', 'mstyle',
  'mmultiscripts', 'mprescripts', 'none']);
const MATH_ATTRIBUTES = new Set(['mathvariant', 'stretchy', 'fence', 'separator',
  'form', 'lspace', 'rspace', 'linethickness', 'accent', 'accentunder', 'movablelimits',
  'largeop', 'scriptlevel', 'displaystyle', 'columnalign', 'rowalign', 'columnspacing',
  'rowspacing', 'rowspan', 'columnspan', 'notation', 'width', 'height', 'depth', 'voffset']);

class ChatGPTTOC {
  constructor() {
    this.sidebar = null;
    this.isVisible = false;
    this.headings = [];
    this.responseGroups = [];
    this.collapsedHeadings = new Set(); // Track collapsed headings by groupIndex-headingIndex
    this.collapsedGroups = new Set(); // Track collapsed groups by groupIndex
    this.rightArrowSVG = '<svg width="12" height="12" viewBox="0 0 12 12" style="vertical-align:middle"><polyline points="4,3 8,6 4,9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    this.downArrowSVG = '<svg width="12" height="12" viewBox="0 0 12 12" style="vertical-align:middle"><polyline points="3,4 6,8 9,4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    this.isDarkMode = false;
    this.lastPath = location.pathname;
    this.conversationRoot = null;
    this.lastTOCSignature = null;
    this.turnCache = new Map();
    this.turnOrder = [];
    this.historyScan = null;
    this.historyScannedRoot = null;
    this.historyStatus = null;
    this.historyResumeTop = 0;
    this.lastRefreshAt = 0;
    this.navigation = null;
    this.preferredWidth = null;
    this.maxSidebarWidth = MAX_SIDEBAR_WIDTH;
    this.openRequested = false;
    this.modalOpen = false;
    this.followPaused = false;
    this.endSelection = null;
    this.followScrollTarget = null;
    this.followFrame = null;
    this.framePending = false;
    this.layoutPending = false;
    this.contentRoots = [];
    this.widthStorageKey = 'chatgptTocWidth';
    this.init();
  }

  init() {
    // Create and inject sidebar
    this.createSidebar();
    
    // Add toggle button
    this.addToggleButton();

    this.refreshOutline();
    
    // Start observing for content changes
    this.observeContentChanges();
    
    // Start observing for theme changes
    this.observeThemeChanges();
    this.observeReadingPosition();
    this.loadWidthPreference();
    // Escape closes the sidebar without disturbing page state
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.defaultPrevented && this.isVisible &&
          !this.modalOpen && !this.hasOpenModal()) this.toggleSidebar();
    });
    // The toolbar icon (background.js) toggles the outline like the page button.
    try {
      globalThis.chrome?.runtime?.onMessage?.addListener((message, _sender, sendResponse) => {
        if (message?.type !== 'shigang:toggle') return;
        if (!this.modalOpen && !this.hasOpenModal()) this.toggleSidebar();
        sendResponse({ visible: this.isVisible });
      });
    } catch (_) { /* Standalone previews and invalidated contexts have no runtime. */ }
  }

  createSidebar() {
    // Create sidebar container
    this.sidebar = document.createElement('div');
    this.sidebar.id = 'chatgpt-toc-sidebar';
    this.sidebar.setAttribute('role', 'complementary');
    this.sidebar.setAttribute('aria-labelledby', 'toc-title');
    this.sidebar.setAttribute('aria-describedby', 'toc-content');
    this.sidebar.setAttribute('aria-hidden', 'true');
    this.sidebar.inert = true;
    this.sidebar.innerHTML = `
      <div class="toc-resize-handle" role="separator" aria-label="${shigangMessage('resizeLabel')}" aria-orientation="vertical" tabindex="0"></div>
      <div class="toc-header">
        <div class="toc-heading-block">
          <div class="toc-eyebrow">SHIGANG / CHATGPT OUTLINE</div>
          <h3 id="toc-title" class="toc-title">${shigangMessage('sidebarTitle')} <span class="toc-title-dot"></span></h3>
        </div>
        <button class="toc-close" id="toc-close" aria-label="${shigangMessage('closeLabel')}">×</button>
      </div>
      <div class="toc-summary" id="toc-summary">${shigangMessage('organizing')}</div>
      <div class="toc-content" id="toc-content" role="region" aria-label="${shigangMessage('navigationLabel')}">
        <div class="toc-loading">${shigangMessage('loading')}</div>
      </div>
      <div class="toc-footer"><span class="toc-status-dot"></span> <span id="toc-status" role="status">${shigangMessage('following')}</span><button class="toc-refresh" type="button" title="${shigangMessage('refreshTitle')}">${shigangMessage('refreshOutline')}</button><button class="toc-width-reset" type="button" title="${shigangMessage('resetWidth')}">${shigangMessage('autoWidth')}</button></div>
    `;
    
    document.body.appendChild(this.sidebar);
    this.sidebar.querySelector('.toc-refresh').addEventListener('click', () => {
      this.historyScannedRoot = null;
      this.refreshOutline();
    });
    this.setupWidthControls();
    
    // Initialize theme
    this.updateTheme();
    
    // Add close button functionality (native buttons already fire click on Enter/Space)
    const closeButton = document.getElementById('toc-close');
    closeButton.addEventListener('click', () => {
      this.toggleSidebar();
    });

    // Attach event delegation for groups, collapse/expand and scroll only once
    const tocContent = document.getElementById('toc-content');
    tocContent.addEventListener('keydown', e => {
      if ((e.key === 'Enter' || e.key === ' ') &&
          e.target.matches('.toc-item, .toc-group-header-clickable:not(button)')) {
        e.preventDefault();
        e.target.click();
      }
    });
    tocContent.addEventListener('click', (e) => {
      const groupCollapseIcon = e.target.closest('.toc-group-collapse-icon');
      if (groupCollapseIcon) {
        const groupHeader = groupCollapseIcon.closest('.toc-group-header');
        if (!groupHeader) return;
        this.toggleGroupCollapse(parseInt(groupHeader.getAttribute('data-group'), 10));
        return;
      }
      const groupHeader = e.target.closest('.toc-group-header-clickable');
      if (groupHeader) {
        this.scrollToResponse(parseInt(groupHeader.getAttribute('data-group'), 10));
        return;
      }
      const collapseIcon = e.target.closest('.toc-collapse-icon');
      if (collapseIcon) {
        const tocItem = collapseIcon.closest('.toc-item');
        if (!tocItem) return;
        const groupIndex = parseInt(tocItem.getAttribute('data-group'), 10);
        const headingIndex = parseInt(tocItem.getAttribute('data-heading'), 10);
        const collapseKey = this.headingCollapseKey(groupIndex, headingIndex);
        if (this.collapsedHeadings.has(collapseKey)) {
          this.collapsedHeadings.delete(collapseKey);
        } else {
          this.collapsedHeadings.add(collapseKey);
        }
        tocItem.classList.toggle('collapsed');
        this.toggleSubheadings(tocItem, groupIndex, headingIndex);
        // Update the icon
        const icon = tocItem.querySelector('.toc-collapse-icon');
        if (icon) {
          icon.innerHTML = tocItem.classList.contains('collapsed') ? this.rightArrowSVG : this.downArrowSVG;
        }
        return;
      }
      // If not collapse icon, check for toc-item (scroll)
      const tocItem = e.target.closest('.toc-item');
      if (tocItem) {
        const groupIndex = parseInt(tocItem.getAttribute('data-group'), 10);
        const headingIndex = parseInt(tocItem.getAttribute('data-heading'), 10);
        this.scrollToHeading(groupIndex, headingIndex);
      }
    });
  }
  addToggleButton() {
    // Create toggle button
    const toggleButton = document.createElement('button');
    toggleButton.id = 'chatgpt-toc-toggle';
    toggleButton.innerHTML = '<svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M7 5h10M7 10h10M7 15h6M3 5h.01M3 10h.01M3 15h.01" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg><span>' + shigangMessage('toggleText') + '</span>';
    toggleButton.title = shigangMessage('openTitle');
    toggleButton.setAttribute('aria-label', shigangMessage('toggleLabel'));
    toggleButton.setAttribute('aria-expanded', 'false');
    toggleButton.setAttribute('aria-controls', 'chatgpt-toc-sidebar');
    
    toggleButton.addEventListener('click', () => {
      this.toggleSidebar();
    });

    document.body.appendChild(toggleButton);
    // Ensure button is visible if sidebar is hidden
    toggleButton.style.display = this.isVisible ? 'none' : '';
  }

  toggleSidebar() {
    this.openRequested = !this.openRequested;
    if (!this.openRequested && this.historyScan) this.historyScan.cancelled = true;
    if (this.openRequested) {
      this.followPaused = false;
      this.refreshOutline();
    }
    this.updateLayout();
    this.syncReadingPosition();
    if (this.isVisible) document.getElementById('toc-close').focus();
  }

  setSidebarVisible(visible) {
    if (!visible) this.stopReadingFollow();
    this.isVisible = visible;
    this.sidebar.style.transform = visible ? 'translateX(0)' : 'translateX(calc(100% + 32px))';
    this.sidebar.inert = !visible;
    this.sidebar.setAttribute('aria-hidden', String(!visible));
    const toggleButton = document.getElementById('chatgpt-toc-toggle');
    if (toggleButton) {
      toggleButton.setAttribute('aria-expanded', String(visible));
      toggleButton.style.display = visible || this.modalOpen ? 'none' : '';
      toggleButton.inert = this.modalOpen;
    }
  }

  hasOpenModal() {
    // The image viewer is an ARIA modal; also support native modal dialogs.
    return Array.from(document.querySelectorAll(
      'dialog:modal, [role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]'
    )).some(modal => !modal.closest('[hidden], [aria-hidden="true"], [inert]') &&
      modal.getClientRects().length > 0 &&
      !['hidden', 'collapse'].includes(getComputedStyle(modal).visibility));
  }

  updateModalState() {
    const open = this.hasOpenModal();
    if (open === this.modalOpen) return open;
    this.modalOpen = open;
    // Hide immediately rather than animating the high-z-index panel over the viewer.
    this.sidebar.style.visibility = open ? 'hidden' : '';
    if (open) {
      this.setSidebarVisible(false);
      if (this.historyScan) {
        this.historyScan.cancelled = true;
        this.historyScan.userInterrupted = true;
      }
      if (this.navigation) this.navigation.cancelled = true;
    } else {
      this.scheduleReadingUpdate(true);
    }
    return open;
  }

  // Preferences use extension storage. Standalone local previews use their own origin.
  previewStorageAvailable() {
    return location.protocol === 'file:' || ['localhost', '127.0.0.1'].includes(location.hostname);
  }

  async loadWidthPreference() {
    try {
      const stored = globalThis.chrome?.storage?.local
        ? (await chrome.storage.local.get(this.widthStorageKey))[this.widthStorageKey]
        : this.previewStorageAvailable() ? JSON.parse(localStorage.getItem(this.widthStorageKey)) : null;
      if (typeof stored === 'number' && Number.isFinite(stored)) {
        this.preferredWidth = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, stored));
      }
    } catch (_) { /* Storage may be disabled; sizing still works for this page. */ }
    this.scheduleReadingUpdate(true);
  }

  async saveWidthPreference() {
    try {
      if (globalThis.chrome?.storage?.local) {
        if (this.preferredWidth === null) await chrome.storage.local.remove(this.widthStorageKey);
        else await chrome.storage.local.set({ [this.widthStorageKey]: this.preferredWidth });
      } else if (this.previewStorageAvailable()) {
        if (this.preferredWidth === null) localStorage.removeItem(this.widthStorageKey);
        else localStorage.setItem(this.widthStorageKey, JSON.stringify(this.preferredWidth));
      }
    } catch (_) { /* Do not interrupt navigation if preferences cannot be saved. */ }
  }

  setupWidthControls() {
    const handle = this.sidebar.querySelector('.toc-resize-handle');
    let drag = null;
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      drag = { x: event.clientX, width: this.sidebar.getBoundingClientRect().width };
      handle.setPointerCapture(event.pointerId);
      this.sidebar.classList.add('toc-resizing');
    });
    handle.addEventListener('pointermove', event => {
      if (!drag) return;
      this.preferredWidth = Math.max(MIN_SIDEBAR_WIDTH, Math.min(this.maxSidebarWidth, drag.width + drag.x - event.clientX));
      this.updateLayout();
    });
    const finishDrag = () => {
      if (!drag) return;
      drag = null;
      this.sidebar.classList.remove('toc-resizing');
      this.saveWidthPreference();
    };
    handle.addEventListener('pointerup', finishDrag);
    handle.addEventListener('pointercancel', finishDrag);
    handle.addEventListener('lostpointercapture', finishDrag);
    handle.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home'].includes(event.key)) return;
      event.preventDefault();
      this.preferredWidth = event.key === 'Home' ? null : Math.max(MIN_SIDEBAR_WIDTH, Math.min(this.maxSidebarWidth,
        this.sidebar.getBoundingClientRect().width + (event.key === 'ArrowLeft' ? 20 : -20)));
      this.updateLayout();
      this.saveWidthPreference();
    });
    this.sidebar.querySelector('.toc-width-reset').addEventListener('click', () => {
      this.preferredWidth = null;
      this.updateLayout();
      this.saveWidthPreference();
    });
  }

  refreshLayoutTargets() {
    const main = this.conversationRoot;
    const roots = new Set(main ? main.querySelectorAll(this.isDotChat ? 'article.message-row[data-message-id] .message-bubble' :
      '[data-markdown-text-style="assistant-message"], [data-message-author-role="assistant"] .markdown, [data-user-message-bubble]'
    ) : []);
    for (const group of this.responseGroups) {
      if (!group.messageElement?.isConnected) continue;
      let covered = false;
      for (const root of roots) {
        if (group.messageElement.contains(root)) { covered = true; break; }
      }
      if (!covered) roots.add(group.messageElement);
      if (group.promptElement && !group.promptElement.querySelector('[data-user-message-bubble]')) roots.add(group.promptElement);
    }
    this.contentRoots = [...roots];
    this.widthObserver?.disconnect();
    if (main) this.widthObserver?.observe(main);
    for (const root of this.contentRoots) this.widthObserver?.observe(root);
    this.scheduleReadingUpdate(true);
  }

  updateLayout() {
    if (this.updateModalState()) return;
    const viewportWidth = document.documentElement.clientWidth;
    const edge = viewportWidth <= 600 ? 8 : 16;
    let right = 0;
    // Include wide code, tables, images and formulas, but respect clipping containers.
    // Ancestor boundaries repeat across siblings, so memoize them for this pass.
    const clipCache = new Map();
    const clipBoundary = parent => {
      if (!parent || parent === document.body) return Infinity;
      if (clipCache.has(parent)) return clipCache.get(parent);
      let boundary = clipBoundary(parent.parentElement);
      if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(parent).overflowX)) {
        boundary = Math.min(boundary, parent.getBoundingClientRect().right);
      }
      clipCache.set(parent, boundary);
      return boundary;
    };
    for (const root of this.contentRoots) {
      for (const element of [root, ...root.querySelectorAll('pre, table, math, img, svg, canvas, code')]) {
        const rect = element.getBoundingClientRect();
        if (!rect.width || !rect.height) continue;
        right = Math.max(right, Math.min(rect.right, clipBoundary(element.parentElement)));
      }
    }
    this.maxSidebarWidth = Math.max(0, Math.min(MAX_SIDEBAR_WIDTH, Math.floor(viewportWidth - right - edge - 16)));
    const width = Math.min(this.preferredWidth ?? DEFAULT_SIDEBAR_WIDTH, this.maxSidebarWidth);
    this.sidebar.style.width = `${Math.max(0, width)}px`;
    const handle = this.sidebar.querySelector('.toc-resize-handle');
    handle.setAttribute('aria-valuemin', String(MIN_SIDEBAR_WIDTH));
    handle.setAttribute('aria-valuemax', String(this.maxSidebarWidth));
    handle.setAttribute('aria-valuenow', String(Math.round(width)));
    const reset = this.sidebar.querySelector('.toc-width-reset');
    reset.disabled = this.preferredWidth === null;
    const wasVisible = this.isVisible;
    this.setSidebarVisible(this.openRequested && width >= MIN_SIDEBAR_WIDTH);
    const toggle = document.getElementById('chatgpt-toc-toggle');
    if (toggle) {
      const cramped = this.maxSidebarWidth < MIN_SIDEBAR_WIDTH;
      toggle.classList.toggle('toc-compact', cramped);
      toggle.title = shigangMessage(cramped ? 'crampedTitle' : 'openTitle');
      // Keep the compact entry near the page header rather than over the answer.
      toggle.style.top = cramped ? '8px' : '80px';
      if (wasVisible && !this.isVisible && this.sidebar.contains(document.activeElement)) toggle.focus({ preventScroll: true });
    }
  }

  scheduleReadingUpdate(layout = false) {
    this.layoutPending ||= layout;
    if (this.framePending) return;
    this.framePending = true;
    requestAnimationFrame(() => {
      this.framePending = false;
      if (this.layoutPending) {
        this.layoutPending = false;
        this.updateLayout();
      }
      this.syncReadingPosition();
    });
  }

  observeReadingPosition() {
    const content = document.getElementById('toc-content');
    let pausedScrollTop = null;
    const pauseFollowing = () => {
      this.followPaused = true;
      pausedScrollTop = this.findConversationScroller()?.scrollTop;
      this.stopReadingFollow();
    };
    content.addEventListener('wheel', pauseFollowing, { passive: true });
    content.addEventListener('pointerdown', pauseFollowing);
    content.addEventListener('keydown', event => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) pauseFollowing();
    });
    // Scroll does not bubble; capture also covers ChatGPT's nested scroll container.
    document.addEventListener('scroll', event => {
      if (event.target instanceof Element && event.target.closest('#chatgpt-toc-sidebar')) return;
      if (event.target !== document && event.target !== document.scrollingElement &&
          !this.contentRoots.some(root => event.target instanceof Element && event.target.contains(root))) return;
      // A body scroll event queued before manual outline input must not resume
      // following unless the reading position actually changed after the pause.
      if (this.followPaused && pausedScrollTop === this.findConversationScroller()?.scrollTop) return;
      this.followPaused = false;
      pausedScrollTop = null;
      this.scheduleReadingUpdate();
    }, { capture: true, passive: true });
    window.addEventListener('resize', () => this.scheduleReadingUpdate(true));
    window.visualViewport?.addEventListener('resize', () => this.scheduleReadingUpdate(true));
    this.widthObserver = new ResizeObserver(() => this.scheduleReadingUpdate(true));
    this.refreshLayoutTargets();
  }

  stopReadingFollow() {
    if (this.followFrame !== null) cancelAnimationFrame(this.followFrame);
    this.followFrame = null;
    this.followScrollTarget = null;
  }

  scrollOutlineTo(top) {
    this.stopReadingFollow();
    this.followScrollTarget = top;
    const content = document.getElementById('toc-content');
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      content.scrollTo({ top, behavior: 'instant' });
      return;
    }
    // Own the animation so manual input cancels it without a compositor tail.
    const from = content.scrollTop;
    let started = null;
    const step = time => {
      started ??= time;
      const progress = Math.min(1, (time - started) / 240);
      const eased = 1 - (1 - progress) ** 3;
      content.scrollTo({ top: from + (top - from) * eased, behavior: 'instant' });
      this.followFrame = progress < 1 ? requestAnimationFrame(step) : null;
    };
    this.followFrame = requestAnimationFrame(step);
  }

  syncReadingPosition() {
    if (!this.isVisible || !this.responseGroups.length) return;
    const scroller = this.findConversationScroller();
    const readingTop = scroller === document.scrollingElement ? 80 : Math.max(80, scroller.getBoundingClientRect().top + 48);
    let current = null;
    let nearest = null;
    let last = null;
    let selected = null;
    for (let groupIndex = 0; groupIndex < this.responseGroups.length; groupIndex++) {
      const group = this.responseGroups[groupIndex];
      const targets = [{ element: group.promptElement || group.messageElement, headingIndex: null },
        ...group.headings.map((element, headingIndex) => ({ element, headingIndex }))];
      for (const target of targets) {
        if (!target.element?.isConnected) continue;
        const rect = target.element.getBoundingClientRect();
        if (!rect.height) continue;
        const entry = { groupIndex, headingIndex: target.headingIndex, top: rect.top };
        if (!last || rect.top >= last.top) last = entry;
        if (this.endSelection?.key === group.key && this.endSelection.headingIndex === target.headingIndex) selected = entry;
        // Scroll offsets are rounded while layout coordinates can be fractional.
        if (rect.top <= readingTop + 1 && (!current || rect.top >= current.top)) current = entry;
        if (rect.top > readingTop + 1 && (!nearest || rect.top < nearest.top)) nearest = entry;
      }
    }
    let entry = current || nearest;
    const maxTop = scroller.scrollHeight - scroller.clientHeight;
    if (Math.abs(maxTop - scroller.scrollTop) <= 1) {
      // At the scroll limit several headings or messages can share one position.
      entry = selected || (maxTop > 1 ? last : entry);
    } else {
      this.endSelection = null;
    }
    if (!entry) return;
    let item = entry.headingIndex === null
      ? this.sidebar.querySelector(`.toc-group-header[data-group="${entry.groupIndex}"]`)
      : this.sidebar.querySelector(`.toc-item[data-group="${entry.groupIndex}"][data-heading="${entry.headingIndex}"]`);
    // Follow the nearest visible ancestor without reopening a user's folded branches.
    while (item && !item.getClientRects().length) {
      const children = item.closest('.toc-children');
      item = children ? children.previousElementSibling : this.sidebar.querySelector(`.toc-group-header[data-group="${entry.groupIndex}"]`);
    }
    if (!item) return;
    const previous = this.sidebar.querySelector('[aria-current="location"]');
    if (previous !== item) {
      previous?.removeAttribute('aria-current');
      item.setAttribute('aria-current', 'location');
    }
    // Manual outline browsing pauses movement, but keeps the reading marker.
    if (this.followPaused) return;
    const content = document.getElementById('toc-content');
    const bounds = content.getBoundingClientRect();
    const rect = item.getBoundingClientRect();
    // Leave the list still through several sections, then bring the current
    // section back to the middle as it approaches either edge.
    const inset = Math.min(80, bounds.height * 0.2, Math.max(0, (bounds.height - rect.height) / 2));
    if (rect.top < bounds.top + inset || rect.bottom > bounds.bottom - inset) {
      const top = Math.max(0, Math.min(content.scrollHeight - content.clientHeight,
        content.scrollTop + rect.top - bounds.top - Math.max(12, (bounds.height - rect.height) / 2)));
      // Repeated body scroll events must not restart the same smooth movement.
      if (Math.abs(top - content.scrollTop) < 1 ||
          (this.followScrollTarget !== null && Math.abs(top - this.followScrollTarget) < 1)) return;
      // Scroll only the directory, never an ancestor or the conversation.
      this.scrollOutlineTo(top);
    }
  }

  findConversationRoot() {
    // ChatGPT caches inactive workspaces in the DOM behind display:none ancestors.
    // Prefer the latest rendered main, including an empty one while a new chat loads.
    return Array.from(document.querySelectorAll('main')).reverse().find(main =>
      !main.closest('[hidden], [aria-hidden="true"], [inert]') &&
      main.getClientRects().length > 0 &&
      !['hidden', 'collapse'].includes(getComputedStyle(main).visibility)
    ) || null;
  }

  get isDotChat() {
    return /^\/dots\/[^/]+/.test(location.pathname);
  }

  collectDotMessages(root) {
    const messages = new Map();
    for (const row of root?.querySelectorAll('article.message-row[data-message-id]') || []) {
      const fromDot = row.dataset.dotMessage === 'true';
      if (!fromDot && !row.classList.contains('self')) continue;
      const id = row.dataset.messageId;
      if (!id || messages.has(id) || row.closest('[hidden], [aria-hidden="true"], [inert]')) continue;
      // Both senders use assistant-styled Markdown, sometimes nested twice.
      // The outer row identifies the sender and contains exactly one message.
      const body = row.querySelector('.message-text');
      messages.set(id, {
        key: id, sender: fromDot ? 'Dot' : 'me', messageElement: row,
        previewHTML: body ? this.renderInlineContent(body, 120) : '', headings: []
      });
    }
    return [...messages.values()];
  }

  extractHeadings() {
    const root = this.findConversationRoot();
    if (this.lastPath !== location.pathname || this.conversationRoot !== root) {
      this.lastPath = location.pathname;
      this.conversationRoot = root;
      if (this.historyScan) this.historyScan.cancelled = true;
      if (this.navigation) this.navigation.cancelled = true;
      this.turnCache.clear();
      this.endSelection = null;
      this.turnOrder = [];
      this.historyScannedRoot = null;
      this.historyStatus = null;
      this.historyResumeTop = 0;
      this.collapsedGroups.clear();
      this.collapsedHeadings.clear();
      this.lastTOCSignature = null;
      this.followPaused = false;
      document.getElementById('toc-content').scrollTop = 0;
    }
    const groups = this.isDotChat ? this.collectDotMessages(root) : this.collectResponseGroups(root);
    this.applyOutlineGroups(groups);
  }

  collectResponseGroups(root) {
    // Keep legacy support, but also recognize the current ChatGPT markup.
    // Do not collect generic .markdown elements: user messages can contain them too.
    const candidates = root ? Array.from(root.querySelectorAll(
      '[data-message-author-role="assistant"], [data-markdown-text-style="assistant-message"]'
    )) : [];
    const turns = root ? Array.from(root.querySelectorAll('[data-turn-key]')) : [];
    const turnSources = new Map(turns.map(turn => [turn, []]));
    for (const candidate of candidates) {
      const turn = candidate.closest('[data-turn-key]');
      if (turnSources.has(turn) && candidate.closest('[data-message-author-role="assistant"], [data-chatgpt-selection-message-id], [data-content-search-unit-key$=":assistant"]')) {
        turnSources.get(turn).push(candidate);
      }
    }
    const messages = new Set(candidates.filter(message => !message.closest('[data-turn-key]')).map(message =>
      message.closest('[data-message-author-role="assistant"]') ||
      message.closest('[data-chatgpt-selection-message-id]') || message
    ));
    const userPrompts = root ? Array.from(root.querySelectorAll(
      '[data-message-author-role="user"], [data-user-message-bubble]'
    )) : [];
    // Find the last prompt preceding a message by binary search: querySelectorAll
    // returns document order, so this is O(log n) per message instead of O(n).
    const findPrecedingPrompt = message => {
      let low = 0;
      let high = userPrompts.length - 1;
      let found = null;
      while (low <= high) {
        const mid = (low + high) >> 1;
        if (userPrompts[mid].compareDocumentPosition(message) & Node.DOCUMENT_POSITION_FOLLOWING) {
          found = userPrompts[mid];
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }
      return found;
    };
    const groups = [];
    const makeGroup = (message, promptElement, sources, key, pending = false, failed = false) => {
      // Match the preceding prompt in DOM order, not by array index (one prompt
      // can have several assistant messages, and old turns may be virtualized).
      const promptHTML = promptElement ? this.renderInlineContent(promptElement, 200) : '';
      // Find headings within this specific message
      const headings = Array.from(new Set(sources.flatMap(source => Array.from(source.querySelectorAll('h1, h2, h3, h4, h5, h6')))))
        .filter(heading => !heading.matches('.sr-only, [data-conversation-role]') &&
          !heading.closest('[hidden], [aria-hidden="true"]'));
      // Get a preview of the message content for the group title
      const previewHTML = promptHTML ? '' : sources.map(source => this.renderInlineContent(source, 50)).join('');
      return {
        key, pending, failed,
        messageElement: message,
        promptElement: promptElement,
        headings: headings,
        promptHTML,
        previewHTML,
        headingHTML: headings.map(heading => this.renderInlineContent(heading))
      };
    };
    // A Work turn contains reasoning, tool activities and the final answer.
    // Only the answer has a message identity / assistant search unit. Reasoning
    // markdown outside those units must never become separate answer groups.
    const scroller = turns.length ? this.findConversationScroller() : null;
    // Page ranks survive virtual-window replacement; pixel positions do not.
    // A newly fetched history prefix can rebase every rank, so shift cached
    // ranks using an overlapping stable turn ID before updating the live ones.
    const rankedTurns = turns.map(turn => ({ turn, rank: this.getTurnRank(turn) }));
    const overlap = rankedTurns.find(({ turn, rank }) => Number.isInteger(rank) &&
      Number.isInteger(this.turnCache.get(`turn:${turn.getAttribute('data-turn-key')}`)?.rank));
    if (overlap) {
      const shift = overlap.rank - this.turnCache.get(`turn:${overlap.turn.getAttribute('data-turn-key')}`).rank;
      if (shift) for (const cached of this.turnCache.values()) {
        if (Number.isInteger(cached.rank)) cached.rank += shift;
      }
    }
    const liveTurns = turns.map(turn => {
      const key = `turn:${turn.getAttribute('data-turn-key')}`;
      const prompt = turn.querySelector('[data-message-author-role="user"], [data-user-message-bubble]');
      const sources = turnSources.get(turn);
      const state = turn.querySelector('[data-talvt-turn-state]')?.getAttribute('data-talvt-turn-state');
      const failed = /error|fail|cancel|interrupt/.test(state || '') || !!turn.querySelector('[role="alert"], [data-testid="conversation-turn-error"]');
      // An empty wrapper is a virtualized turn, rather than a deleted answer.
      if (!prompt && !sources.length) {
        const cached = this.turnCache.get(key);
        return cached ? { ...cached, messageElement: turn } : null;
      }
      const group = makeGroup(sources[0] || turn, prompt, sources, key, !failed && state !== 'complete' && (!sources.length || !!state), failed);
      group.rank = this.getTurnRank(turn);
      group.position = scroller ? turn.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop : 0;
      // During remount ChatGPT briefly hides the existing answer before its
      // measured height settles. Do not replace a complete outline with zero
      // headings merely because those same headings are temporarily hidden.
      const cached = this.turnCache.get(key);
      if (!group.headings.length && cached?.headings.length && sources.some(source =>
        Array.from(source.querySelectorAll('h1,h2,h3,h4,h5,h6')).some(heading =>
          !heading.matches('.sr-only, [data-conversation-role]') && heading.closest('[hidden], [aria-hidden="true"]')))) {
        return { ...cached, messageElement: turn, promptElement: prompt, rank: group.rank, position: group.position };
      }
      // Store only outline data, never detached copies of an entire transcript.
      this.turnCache.set(key, { ...group, messageElement: null, promptElement: null,
        headings: group.headings.map(heading => document.createElement(heading.tagName)) });
      return group;
    }).filter(Boolean);
    // Merge newly loaded older turns before their known successors. Stable keys
    // survive DOM replacement, unloading and regeneration within the same turn.
    const order = [...this.turnOrder];
    let nextKey = null;
    for (let i = turns.length - 1; i >= 0; i--) {
      const key = `turn:${turns[i].getAttribute('data-turn-key')}`;
      const previousIndex = order.indexOf(key);
      if (previousIndex >= 0) order.splice(previousIndex, 1);
      const nextIndex = nextKey === null ? -1 : order.indexOf(nextKey);
      order.splice(nextIndex < 0 ? order.length : nextIndex, 0, key);
      nextKey = key;
    }
    if (order.every(key => Number.isInteger(this.turnCache.get(key)?.rank))) {
      order.sort((a, b) => this.turnCache.get(a).rank - this.turnCache.get(b).rank);
    }
    this.turnOrder = order;
    const liveByKey = new Map(liveTurns.map(group => [group.key, group]));
    for (const key of order) {
      const group = liveByKey.get(key) || this.turnCache.get(key);
      if (group) groups.push(group);
    }
    messages.forEach(message => {
      groups.push(makeGroup(message, findPrecedingPrompt(message), [message], message));
    });
    return groups;
  }

  applyOutlineGroups(groups) {
    const signature = JSON.stringify(groups.map(group => [
      typeof group.key === 'string' ? group.key : '', group.sender, group.pending, group.failed, group.promptHTML, group.previewHTML,
      group.headings.map((heading, i) => [heading.tagName, group.headingHTML[i]])
    ]));
    const sameTargets = groups.length === this.responseGroups.length && groups.every((group, i) => {
      const previous = this.responseGroups[i];
      return group.messageElement === previous.messageElement &&
        group.promptElement === previous.promptElement &&
        group.headings.length === previous.headings.length &&
        group.headings.every((heading, j) => heading === previous.headings[j]);
    });
    this.responseGroups = groups;
    // Flatten all headings for backward compatibility
    this.headings = this.responseGroups.flatMap(group => group.headings);
    // Layout targets only change with the message set; streaming text edits keep
    // the same elements, and the ResizeObserver already covers their size changes.
    if (!sameTargets) this.refreshLayoutTargets();
    if (sameTargets && signature === this.lastTOCSignature) return;
    this.updateTOC();
    // Commit after rendering: an exception must not suppress the next retry.
    this.lastTOCSignature = signature;
  }

  refreshOutline() {
    try {
      this.lastRefreshAt = Date.now();
      // Modal libraries hide/inert the conversation. Keep its outline and folds.
      if (this.updateModalState()) return;
      this.extractHeadings();
      this.setStatus(this.historyStatus);
      if (this.openRequested && this.historyScannedRoot !== this.conversationRoot &&
          !this.historyScan && !this.navigation && this.turnCache.size && !this.responseGroups.some(group => group.pending)) {
        void this.loadHistory();
      }
    } catch (error) {
      this.lastTOCSignature = null;
      this.setStatus('updateFailed');
      console.warn('Shigang: outline update failed; will retry.', error);
    }
  }

  setStatus(key = null) {
    const status = this.sidebar.querySelector('#toc-status');
    const text = shigangMessage(key || 'following');
    if (status.textContent !== text) status.textContent = text;
  }

  findConversationScroller() {
    const root = this.conversationRoot;
    const start = (this.isDotChat ? this.responseGroups[0]?.messageElement :
      root?.querySelector('[data-turn-key], [data-message-author-role], [data-markdown-text-style]')) || root;
    for (let parent = start; parent && parent !== document.body; parent = parent.parentElement) {
      if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight + 1) return parent;
    }
    return document.scrollingElement;
  }

  getTurnRank(turn) {
    const value = turn.querySelector('[data-content-search-turn-key]')?.getAttribute('data-content-search-turn-key');
    const match = /^fallback-turn-(\d+)$/.exec(value || '');
    return match ? Number(match[1]) : null;
  }

  async loadHistory() {
    if (this.modalOpen || this.historyScan || this.navigation || !this.conversationRoot) return;
    const root = this.conversationRoot;
    const path = location.pathname;
    const scroller = this.findConversationScroller();
    if (!scroller?.clientHeight) return;
    const scan = { cancelled: false, userInterrupted: false };
    this.historyScan = scan;
    this.historyStatus = 'loadingHistory';
    this.setStatus(this.historyStatus);
    const top = scroller.scrollTop;
    const bounds = scroller.getBoundingClientRect();
    const anchor = Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6,[data-user-message-bubble]'))
      .find(element => element.getBoundingClientRect().height && element.getBoundingClientRect().top >= bounds.top);
    const anchorTop = anchor?.getBoundingClientRect().top;
    const anchorGroup = this.responseGroups.find(group => group.promptElement === anchor || group.headings.includes(anchor));
    const anchorHeading = anchorGroup?.headings.indexOf(anchor) ?? -1;
    const valid = () => !scan.cancelled && root === this.conversationRoot && path === location.pathname && this.openRequested;
    const interrupt = event => {
      if (event.target instanceof Element && event.target.closest('#chatgpt-toc-sidebar, #chatgpt-toc-toggle')) return;
      if (event.type === 'keydown' && !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) return;
      scan.cancelled = true;
      scan.userInterrupted = true;
    };
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    for (const type of events) document.addEventListener(type, interrupt, { capture: true, passive: true });
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
    let complete = false;
    let resumeTop = this.historyResumeTop;
    try {
      // Walk the actual transcript so ChatGPT mounts virtualized/lazy turns.
      // No backend API, credentials or persistent chat storage are involved.
      scroller.scrollTo({ top: resumeTop, behavior: 'instant' });
      const deadline = Date.now() + 45000;
      let bottomStable = 0;
      let previousSize = -1;
      for (let step = 0; step < 180 && Date.now() < deadline && valid(); step++) {
        await pause(step === 0 ? 1000 : 200);
        if (!valid()) break;
        this.extractHeadings();
        const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
        bottomStable = atBottom && this.turnCache.size === previousSize ? bottomStable + 1 : 0;
        previousSize = this.turnCache.size;
        if (bottomStable >= 4) { complete = true; break; }
        // Skip the already mounted portion of a very long answer, but never
        // skip an empty turn placeholder that still needs to be mounted.
        let nextTop = scroller.scrollTop + scroller.clientHeight * 0.8;
        const viewportTop = scroller.getBoundingClientRect().top;
        for (const turn of root.querySelectorAll('[data-turn-key]')) {
          const rect = turn.getBoundingClientRect();
          if (rect.top <= viewportTop + scroller.clientHeight && rect.bottom > viewportTop &&
              turn.querySelector('[data-user-message-bubble], [data-message-author-role], [data-markdown-text-style]')) {
            nextTop = Math.max(nextTop, scroller.scrollTop + rect.bottom - viewportTop - 24);
          }
        }
        scroller.scrollTo({ top: nextTop, behavior: 'instant' });
        resumeTop = scroller.scrollTop;
      }
    } catch (error) {
      console.warn('Shigang: history scan interrupted.', error);
    } finally {
      if (root === this.conversationRoot && path === location.pathname) {
        // User interaction wins: never undo a deliberate scroll/click.
        if (!scan.userInterrupted) {
          scroller.scrollTo({ top, behavior: 'instant' });
          await pause(200);
          if (root === this.conversationRoot && path === location.pathname && !scan.userInterrupted) {
            this.refreshOutline();
            const group = this.responseGroups.find(group => group.key === anchorGroup?.key);
            const restoredAnchor = anchor?.isConnected ? anchor : anchorHeading >= 0 ? group?.headings[anchorHeading] : group?.promptElement;
            if (root === this.conversationRoot && restoredAnchor?.isConnected && restoredAnchor.getClientRects().length) scroller.scrollTop += restoredAnchor.getBoundingClientRect().top - anchorTop;
          }
        }
        if (root === this.conversationRoot && path === location.pathname) {
          this.historyScannedRoot = root;
          this.historyStatus = complete ? null : 'historyPartial';
          this.historyResumeTop = complete ? 0 : resumeTop;
        }
      }
      for (const type of events) document.removeEventListener(type, interrupt, true);
      this.historyScan = null;
      this.refreshOutline();
    }
  }

  renderInlineContent(source, maxLength = Infinity) {
    // Read the already-rendered Markdown, without copying site controls, URLs,
    // event handlers or arbitrary styles into the clickable directory.
    const cleanMath = node => {
      if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent);
      if (node.nodeType !== Node.ELEMENT_NODE || !MATH_TAGS.has(node.localName)) return null;
      const copy = document.createElementNS('http://www.w3.org/1998/Math/MathML', node.localName);
      for (const attribute of node.attributes) {
        if (MATH_ATTRIBUTES.has(attribute.name) && /^[\w\s+.,%()|\-]+$/.test(attribute.value)) {
          copy.setAttribute(attribute.name, attribute.value);
        }
      }
      for (const child of node.childNodes) {
        const clean = cleanMath(child);
        if (clean) copy.appendChild(clean);
      }
      return copy;
    };
    let length = 0;
    let truncated = false;
    const appendText = (text, target) => {
      if (length + text.length > maxLength) truncated = true;
      const visible = text.slice(0, Math.max(0, maxLength - length));
      target.appendChild(document.createTextNode(visible));
      length += visible.length;
    };
    const visit = (node, target) => {
      if (node.nodeType === Node.TEXT_NODE) { appendText(node.textContent, target); return; }
      if (node.nodeType !== Node.ELEMENT_NODE || SKIPPED_TAGS.has(node.localName)) return;
      // KaTeX includes MathML, a TeX annotation and visual HTML for one formula.
      // Copy only the MathML expression: Chrome renders it without KaTeX assets.
      if (node.matches('math, .katex, .katex-display, mjx-container, [data-math-source]')) {
        const math = node.matches('math') ? node : node.querySelector('math');
        if (math) {
          if (length >= maxLength) { truncated = true; return; }
          const wrapper = document.createElement('span');
          wrapper.className = 'toc-math';
          const clean = cleanMath(math);
          clean.setAttribute('display', 'inline');
          wrapper.appendChild(clean);
          // A formula is indivisible; never cut through a fraction or matrix.
          length += clean.textContent.length;
          target.appendChild(wrapper);
          return;
        }
        if (node.hasAttribute('data-math-source')) {
          appendText(node.getAttribute('data-math-source'), target);
          return;
        }
      }
      if (node.matches('[hidden], [aria-hidden="true"], .sr-only, [data-conversation-role]')) return;
      const copy = INLINE_TAGS.has(node.localName) ? document.createElement(node.localName) : target;
      for (const child of node.childNodes) visit(child, copy);
      if (copy !== target) target.appendChild(copy);
    };
    const output = document.createElement('span');
    for (const child of source.childNodes) visit(child, output);
    if (truncated) output.appendChild(document.createTextNode('…'));
    return output.innerHTML.trim();
  }

  updateTOC() {
    const tocContent = document.getElementById('toc-content');
    this.stopReadingFollow();
    const previousScrollTop = tocContent.scrollTop;
    const dot = this.isDotChat;
    document.getElementById('toc-summary').textContent = dot
      ? shigangMessage('messageCount', this.responseGroups.length) : shigangMessage('summary', this.responseGroups.length, this.headings.length);
    if (this.responseGroups.length === 0) {
      tocContent.innerHTML = `<div class="toc-empty">${shigangMessage(dot ? 'emptyMessages' : 'emptyResponses')}</div>`;
      return;
    }
    let tocHTML = '';
    this.responseGroups.forEach((group, groupIndex) => {
      if (dot) {
        tocHTML += `<button type="button" class="toc-group-header toc-group-header-clickable toc-message" data-group="${groupIndex}">
          <span class="toc-sender">${group.sender === 'me' ? shigangMessage('senderMe') : 'Dot'}</span>
          <span class="toc-group-prompt">${group.previewHTML || shigangMessage('messageFallback')}</span>
        </button>`;
        return;
      }
      const isGroupCollapsed = this.collapsedGroups.has(group.key);
      tocHTML += `
        <div class="toc-group-header toc-group-header-clickable" role="button" tabindex="0" aria-expanded="${!isGroupCollapsed}" data-group="${groupIndex}">
          <div class="toc-group-text">
            <span class="toc-group-title"><span class="toc-group-number">${String(groupIndex + 1).padStart(2, '0')}</span> ${shigangMessage('promptLabel')} <span class="toc-group-count">${shigangMessage('headingCount', group.headings.length)}</span></span>
            <span class="toc-group-prompt">${group.promptHTML || group.previewHTML || shigangMessage('newResponse')}</span>
          </div>
          <span class="toc-group-collapse-icon">${isGroupCollapsed ? this.rightArrowSVG : this.downArrowSVG}</span>
        </div>
      `;
      // Render headings as a nested tree
      const emptyKey = group.failed ? 'responseFailed' : group.pending ? 'responsePending' : 'emptyHeadings';
      tocHTML += `<div class="toc-group-content" data-group="${groupIndex}" style="display:${isGroupCollapsed ? 'none' : 'block'};">${group.headings.length ? this.renderHeadingsTree(group.headings, groupIndex) : `<div class="toc-empty">${shigangMessage(emptyKey)}</div>`}</div>`;
      if (groupIndex < this.responseGroups.length - 1) {
        tocHTML += '<div class="toc-group-separator"></div>';
      }
    });
    tocContent.innerHTML = tocHTML;
    tocContent.scrollTop = previousScrollTop;
    this.scheduleReadingUpdate();
  }

  renderHeadingsTree(headings, groupIndex) {
    // Build a tree structure from flat headings array
    const tree = [];
    const stack = [];
    headings.forEach((heading, i) => {
      const node = {
        index: i,
        level: parseInt(heading.tagName.charAt(1), 10),
        html: this.responseGroups[groupIndex].headingHTML[i],
        children: [],
        heading
      };
      while (stack.length && stack[stack.length - 1].level >= node.level) {
        stack.pop();
      }
      if (stack.length) {
        stack[stack.length - 1].children.push(node);
      } else {
        tree.push(node);
      }
      stack.push(node);
    });
    // Recursively render tree
    const renderNodes = (nodes, depth = 0) => {
      let html = '';
      nodes.forEach((node) => {
        const collapseKey = this.headingCollapseKey(groupIndex, node.index);
        const isCollapsed = this.collapsedHeadings.has(collapseKey);
        const hasSub = node.children.length > 0;
        html += `<div class="toc-item toc-h${node.level}${isCollapsed ? ' collapsed' : ''}" role="button" tabindex="0" data-group="${groupIndex}" data-heading="${node.index}" style="--toc-depth: ${depth};">
          <span class="toc-text">${node.html}</span>
          ${hasSub ? `<span class="toc-collapse-icon">${isCollapsed ? this.rightArrowSVG : this.downArrowSVG}</span>` : ''}
        </div>`;
        if (hasSub) {
          html += `<div class="toc-children" style="display:${isCollapsed ? 'none' : 'block'};">${renderNodes(node.children, depth + 1)}</div>`;
        }
      });
      return html;
    };
    return renderNodes(tree);
  }

  toggleSubheadings(tocItem, groupIndex, headingIndex) {
    // Find the next sibling .toc-children and toggle its display
    const children = tocItem.nextElementSibling;
    if (children && children.classList.contains('toc-children')) {
      children.style.display = children.style.display === 'none' ? 'block' : 'none';
    }
  }

  scrollToResponse(groupIndex) {
    void this.navigateToGroup(groupIndex);
  }

  toggleGroupCollapse(groupIndex) {
    const key = this.responseGroups[groupIndex]?.key;
    if (this.collapsedGroups.has(key)) {
      this.collapsedGroups.delete(key);
    } else {
      this.collapsedGroups.add(key);
    }
    
    // Update the UI
    const groupHeader = document.querySelector(`[data-group="${groupIndex}"].toc-group-header`);
    const groupContent = document.querySelector(`.toc-group-content[data-group="${groupIndex}"]`);
    const collapseIcon = groupHeader?.querySelector('.toc-group-collapse-icon');
    
    if (groupContent && collapseIcon) {
      const isCollapsed = this.collapsedGroups.has(key);
      groupContent.style.display = isCollapsed ? 'none' : 'block';
      collapseIcon.innerHTML = isCollapsed ? this.rightArrowSVG : this.downArrowSVG;
      groupHeader.setAttribute('aria-expanded', String(!isCollapsed));
    }
  }

  scrollToHeading(groupIndex, headingIndex) {
    void this.navigateToGroup(groupIndex, headingIndex);
  }

  headingCollapseKey(groupIndex, headingIndex) {
    const key = this.responseGroups[groupIndex]?.key;
    return `${typeof key === 'string' ? key : groupIndex}-${headingIndex}`;
  }

  resolveNavigationTop(scroller, target, key, headingIndex) {
    const viewportTop = scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top + scroller.clientTop;
    const wantedTop = scroller.scrollTop + target.getBoundingClientRect().top - viewportTop;
    const maxTop = scroller.scrollHeight - scroller.clientHeight;
    this.endSelection = wantedTop >= maxTop - 1 ? { key, headingIndex } : null;
    return Math.max(0, Math.min(wantedTop, maxTop));
  }

  async navigateToGroup(groupIndex, headingIndex = null) {
    const original = this.responseGroups[groupIndex];
    if (!original) return;
    this.endSelection = null;
    if (this.navigation) this.navigation.cancelled = true;
    const navigation = { cancelled: false };
    this.navigation = navigation;
    if (this.historyScan) {
      this.historyScan.cancelled = true;
      this.historyScan.userInterrupted = true;
    }
    const root = this.conversationRoot;
    const path = location.pathname;
    const targetOf = group => headingIndex === null ? group?.promptElement || group?.messageElement : group?.headings[headingIndex];
    const valid = () => this.navigation === navigation && !navigation.cancelled &&
      root === this.conversationRoot && path === location.pathname;
    const interrupt = event => {
      if (event.target instanceof Element && event.target.closest('#chatgpt-toc-sidebar, #chatgpt-toc-toggle')) return;
      if (event.type === 'keydown' && !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) return;
      navigation.cancelled = true;
    };
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    for (const type of events) document.addEventListener(type, interrupt, { capture: true, passive: true });
    try {
      if (this.isDotChat || typeof original.key !== 'string') {
        let target = targetOf(original);
        if (this.isDotChat && (!target?.isConnected || target.dataset.messageId !== original.key)) {
          this.refreshOutline();
          target = this.responseGroups.find(group => group.key === original.key)?.messageElement;
        }
        if (!valid() || !target?.isConnected) {
          this.setStatus('navigationFailed');
          return;
        }
        this.resolveNavigationTop(this.findConversationScroller(), target, original.key, headingIndex);
        target.scrollIntoView({ behavior: this.endSelection ? 'instant' : 'smooth', block: 'start' });
        this.syncReadingPosition();
        return;
      }
      this.historyScannedRoot = root;
      const scroller = this.findConversationScroller();
      let low = 0;
      let high = scroller.scrollHeight - scroller.clientHeight;
      let stable = 0;
      let lastTarget = null;
      let seeded = false;
      let fallbackTop = 0;
      // Mounting a turn changes measured heights and may restore an old scroll
      // anchor asynchronously. Reacquire the live heading and confirm alignment
      // across several frames instead of firing one smooth scroll at stale DOM.
      for (let attempt = 0; attempt < 60 && valid(); attempt++) {
        this.refreshOutline();
        if (!valid()) return;
        const group = this.responseGroups.find(group => group.key === original.key);
        const target = targetOf(group);
        const ready = target?.isConnected && target.getBoundingClientRect().height > 0 &&
          !target.closest('[hidden], [aria-hidden="true"]') &&
          (headingIndex !== null || group.promptElement);
        const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        if (ready) {
          const desired = this.resolveNavigationTop(scroller, target, original.key, headingIndex);
          if (Math.abs(scroller.scrollTop - desired) > 1) {
            scroller.scrollTo({ top: desired, behavior: 'instant' });
            stable = 0;
          } else {
            stable = target === lastTarget ? stable + 1 : 1;
          }
          if (this.endSelection) this.syncReadingPosition();
          if (stable >= 5) return;
          lastTarget = target;
        } else {
          stable = 0;
          const turn = Array.from(root.querySelectorAll('[data-turn-key]')).find(turn => `turn:${turn.getAttribute('data-turn-key')}` === original.key);
          if (turn) {
            const desired = Math.max(0, Math.min(maxTop,
              scroller.scrollTop + turn.getBoundingClientRect().top - scroller.getBoundingClientRect().top));
            if (Math.abs(scroller.scrollTop - desired) > 2) scroller.scrollTo({ top: desired, behavior: 'instant' });
          } else if (!seeded) {
            // The cached coordinate is only a first probe. History prepending
            // and height estimation can make it point to a completely different turn.
            scroller.scrollTo({ top: Math.min(maxTop, group?.position || original.position || 0), behavior: 'instant' });
            seeded = true;
          } else {
            const ranked = Array.from(root.querySelectorAll('[data-turn-key]'), turn => ({
              rank: this.getTurnRank(turn),
              top: scroller.scrollTop + turn.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
              bottom: scroller.scrollTop + turn.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top
            })).filter(turn => Number.isInteger(turn.rank));
            const rank = group?.rank ?? original.rank;
            high = Math.min(high, maxTop);
            if (Number.isInteger(rank) && ranked.length) {
              const first = ranked.reduce((a, b) => a.rank < b.rank ? a : b);
              const last = ranked.reduce((a, b) => a.rank > b.rank ? a : b);
              // Use measured turn boundaries, not the current scroll offset:
              // the host may have moved the viewport since mounting this window.
              if (rank < first.rank) {
                high = Math.min(high, Math.max(0, first.top));
                if (low >= high) low = 0;
              } else if (rank > last.rank) {
                low = Math.max(low, Math.min(maxTop, last.bottom));
                if (high <= low) high = maxTop;
              }
              // Within the requested rank range, give the renderer time to mount it.
              else { await new Promise(resolve => setTimeout(resolve, 120)); continue; }
              scroller.scrollTo({ top: (low + high) / 2, behavior: 'instant' });
            } else {
              // Older markup may have stable turn IDs but no rank markers.
              // Search rendered windows without assuming cached offsets are current.
              scroller.scrollTo({ top: Math.min(maxTop, fallbackTop), behavior: 'instant' });
              fallbackTop += scroller.clientHeight * 0.8;
            }
          }
        }
        await new Promise(resolve => setTimeout(resolve, 120));
      }
      if (valid()) this.setStatus('navigationFailed');
    } catch (error) {
      this.setStatus('navigationFailed');
      console.warn('Shigang: navigation could not load the target.', error);
    } finally {
      for (const type of events) document.removeEventListener(type, interrupt, true);
      if (this.navigation === navigation) this.navigation = null;
    }
  }

  observeContentChanges() {
    let refreshTimer = null;
    this.contentObserver = new MutationObserver(mutations => {
      const changed = mutations.some(mutation => {
        const element = mutation.target.nodeType === Node.ELEMENT_NODE
          ? mutation.target : mutation.target.parentElement;
        return element && !element.closest('#chatgpt-toc-sidebar, #chatgpt-toc-toggle');
      });
      // Throttle instead of debounce so streaming replies still update regularly.
      if (!changed) return;
      // Modal changes must take effect before the throttled outline refresh.
      this.updateModalState();
      if (refreshTimer !== null) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        this.refreshOutline();
      }, 200);
    });
    this.contentObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['data-message-author-role', 'data-markdown-text-style',
        'data-user-message-bubble', 'data-chatgpt-selection-message-id', 'hidden', 'aria-hidden',
        'data-turn-key', 'data-content-search-unit-key', 'data-content-search-turn-key', 'data-message-id', 'data-dot-message',
        'data-talvt-turn-state', 'data-markdown-text-tone', 'inert',
        'role', 'aria-modal', 'open',
        'class', 'style', 'data-math-source', 'mathvariant', 'displaystyle']
    });
    // SPA navigation can change the URL without changing the rendered text.
    setInterval(() => {
      if (this.lastPath !== location.pathname || (this.openRequested && Date.now() - this.lastRefreshAt >= 1500)) this.refreshOutline();
    }, 1000);
    window.addEventListener('pageshow', () => this.refreshOutline());
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) this.refreshOutline();
    });
  }

  detectDarkMode() {
    if (document.documentElement.classList.contains('dark') || document.documentElement.dataset.theme === 'dark') return true;
    if (document.documentElement.classList.contains('light') || document.documentElement.dataset.theme === 'light') return false;
    // Check if the system/browser prefers dark color scheme
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  updateTheme() {
    const wasDarkMode = this.isDarkMode;
    this.isDarkMode = this.detectDarkMode();
    
    if (wasDarkMode !== this.isDarkMode && this.sidebar) {
      if (this.isDarkMode) {
        this.sidebar.classList.add('dark-mode');
      } else {
        this.sidebar.classList.remove('dark-mode');
      }
    }

    const toggleButton = document.getElementById('chatgpt-toc-toggle');
    if (toggleButton) {
      toggleButton.classList.toggle('dark-mode', this.isDarkMode);
    }
  }

  observeThemeChanges() {
    // Initial theme detection
    this.updateTheme();
    const themeObserver = new MutationObserver(() => this.updateTheme());
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    
    // Listen for system theme changes
    if (window.matchMedia) {
      const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      mediaQuery.addEventListener('change', () => {
        this.updateTheme();
      });
    }
  }
}

// Initialize the extension when the page loads, guarding against reinjection
// (extension updates or duplicate content-script registration).
const bootShigangTOC = () => {
  if (globalThis.__shigangTOCInstance) return;
  globalThis.__shigangTOCInstance = new ChatGPTTOC();
};
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootShigangTOC);
} else {
  bootShigangTOC();
}
