/**
 * Conversation highlighter — client module.
 *
 * Selects settled conversation text through its own document selection
 * listeners (independent of the host's single-winner Quote gesture) and paints
 * the selection with color <mark> elements. Highlights are stored per session
 * in localStorage and re-applied as message nodes settle, so they survive
 * reload, history paging, and React re-renders.
 */
window.__ModuleLoader__.load({
  id: 'dsh-conversation-highlighter',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'conversationHighlighter'
    const COLORS = ['yellow', 'green', 'blue', 'red', 'orange', 'purple']
    const SWATCH_COLORS = {
      yellow: '#facc15', green: '#4ade80', blue: '#60a5fa', red: '#f87171', orange: '#fb923c',
      purple: '#a78bfa',
    }

    /* ------------------------------------------------------------------ *
     * Locale dictionaries (runtime copy for the Client locale service).
     * ------------------------------------------------------------------ */
    const zh = {
      highlight: '高亮',
      yellow: '黄色',
      green: '绿色',
      blue: '蓝色',
      red: '红色',
      orange: '橙色',
      purple: '紫色',
      fill: '填充',
      wavy: '波浪线',
      wavyShort: '波浪',
      copy: '复制',
      copied: '已复制',
      remove: '移除高亮',
      clearAll: '清除本对话高亮',
      panel: '高亮',
      searchPlaceholder: '搜索高亮文字或时间…',
      noMatches: '还没有匹配的高亮',
    }
    const en = {
      highlight: 'Highlight',
      yellow: 'Yellow',
      green: 'Green',
      blue: 'Blue',
      red: 'Red',
      orange: 'Orange',
      purple: 'Purple',
      fill: 'Fill',
      wavy: 'Wavy underline',
      wavyShort: 'Wavy',
      copy: 'Copy',
      copied: 'Copied',
      remove: 'Remove highlight',
      clearAll: 'Clear conversation highlights',
      panel: 'Highlights',
      searchPlaceholder: 'Search highlighted text or time…',
      noMatches: 'No matching highlights',
    }

    /* ------------------------------------------------------------------ *
     * Persistence: the Host writes the highlights JSON (default
     * ~/.dsh-highlights/highlights.json, DSH_HIGHLIGHTER_FILE overrides it).
     * localStorage is kept as a mirror/fallback so a temporary Host failure
     * loses nothing, and an existing localStorage-only set is migrated once.
     * ------------------------------------------------------------------ */
    const STORAGE_KEY = 'dsh-conversation-highlighter:v1'
    const HOST_PATH = 'api/highlighter'

    let state = {}
    let saveTimer = null
    let saving = false
    let savePending = false

    function readAll() { return state }

    function recordsFor(sessionId) {
      const list = state[sessionId]
      return Array.isArray(list) ? list : []
    }

    function writeRecords(sessionId, records) {
      state = { ...state, [sessionId]: records }
      persist()
    }

    function persist() {
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)) } catch { /* ignore */ }
      if (saveTimer !== null) clearTimeout(saveTimer)
      saveTimer = setTimeout(() => { saveTimer = null; void hostSave() }, 250)
    }

    /** POST one load/save request to the Host's exact route; null on any failure. */
    async function hostCall(endpoint, payload) {
      try {
        const response = await fetch(HOST_PATH, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ endpoint, payload }),
        })
        if (!response.ok) return null
        return await response.json()
      } catch {
        return null
      }
    }

    async function hostSave() {
      if (saving) { savePending = true; return }
      saving = true
      try { await hostCall('save', state) } catch { /* keep localStorage mirror */ }
      saving = false
      if (savePending) { savePending = false; void hostSave() }
    }

    function adoptState(value) {
      if (value && typeof value === 'object' && !Array.isArray(value)) state = value
    }

    async function loadState() {
      let loaded = false
      // The synchronous localStorage mirror is always the most recent write.
      try {
        const raw = localStorage.getItem(STORAGE_KEY)
        if (raw) {
          const parsed = JSON.parse(raw)
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            && Object.keys(parsed).length > 0) {
            adoptState(parsed)
            loaded = true
          }
        }
      } catch { /* fall through to the durable file */ }
      // Restore from the durable file after app data was cleared or removed.
      if (!loaded) {
        const result = await hostCall('load', {})
        if (result && result.ok && result.value && typeof result.value === 'object'
          && !Array.isArray(result.value) && Object.keys(result.value).length > 0) {
          adoptState(result.value)
          loaded = true
        }
      }
      bumpStore()
      syncHighlights()
      // Keep the durable file in step with the live mirror (seed after a restore).
      if (loaded) void hostSave()
    }

    let uidSeq = 0
    function uid() {
      uidSeq += 1
      return 'hl-' + Date.now().toString(36) + '-' + uidSeq.toString(36) + '-' + Math.random().toString(36).slice(2, 8)
    }

    /** When a highlight was made; older records carry it in the uid prefix. */
    function highlightTime(record) {
      if (record && typeof record.createdAt === 'number' && Number.isFinite(record.createdAt)) {
        return record.createdAt
      }
      const match = record && typeof record.id === 'string' ? /^hl-([0-9a-z]+)-/.exec(record.id) : null
      if (!match) return null
      const value = parseInt(match[1], 36)
      return Number.isFinite(value) && value > 0 ? value : null
    }

    /** Local, sortable date/time text shown in the Highlights panel. */
    function formatHighlightTime(ms) {
      if (!ms) return ''
      const date = new Date(ms)
      if (Number.isNaN(date.getTime())) return ''
      const pad = (value) => String(value).padStart(2, '0')
      return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
        + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
    }

    /* ------------------------------------------------------------------ *
     * Tiny external store so dock/surface re-render on persistence changes.
     * ------------------------------------------------------------------ */
    const storeListeners = new Set()
    let storeVersion = 0
    function bumpStore() {
      storeVersion += 1
      for (const listener of [...storeListeners]) listener()
    }
    function subscribeStore(listener) {
      storeListeners.add(listener)
      return () => { storeListeners.delete(listener) }
    }
    function storeSnapshot() { return storeVersion }

    /* ------------------------------------------------------------------ *
     * DOM helpers.
     * ------------------------------------------------------------------ */
    function asElement(node) {
      return node && node.nodeType === 1 ? node : (node && node.parentElement) || null
    }

    function textSourceOf(node) {
      const el = asElement(node)
      return el ? el.closest('[data-text-interaction-source]') : null
    }

    function nodeKeyOf(node) {
      const el = asElement(node)
      return el ? el.closest('[data-chat-node-key]')?.getAttribute('data-chat-node-key') ?? null : null
    }

    function sessionIdOf(node) {
      const el = asElement(node)
      return el ? el.closest('[data-conversation-session]')?.getAttribute('data-conversation-session') ?? null : null
    }

    /** All text nodes under a node; optionally skip text already wrapped in a highlight mark. */
    function collectTextNodes(root, skipMarks) {
      const nodes = []
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (skipMarks) {
            const parent = node.parentElement
            if (parent && parent.closest('[data-highlight-id]')) return NodeFilter.FILTER_REJECT
          }
          return NodeFilter.FILTER_ACCEPT
        },
      })
      let node
      while ((node = walker.nextNode())) nodes.push(node)
      return nodes
    }

    function flattenTextNodes(root) { return collectTextNodes(root, true) }

    /** A full text model, marks included, so saved occurrences stay stable. */
    function buildTextModel(root) {
      const nodes = collectTextNodes(root, false)
      const starts = []
      const index = new Map()
      let combined = ''
      for (let i = 0; i < nodes.length; i += 1) {
        const node = nodes[i]
        index.set(node, i)
        starts.push(combined.length)
        combined += node.nodeValue
      }
      return { nodes, starts, index, combined }
    }

    /** Map a character offset in the concatenated text back to a text node position. */
    function locatePosition(nodes, starts, combined, pos) {
      if (nodes.length === 0) return { node: null, offset: 0 }
      if (pos >= combined.length) {
        const last = nodes[nodes.length - 1]
        return { node: last, offset: last.nodeValue.length }
      }
      for (let i = nodes.length - 1; i >= 0; i--) {
        if (starts[i] <= pos) return { node: nodes[i], offset: pos - starts[i] }
      }
      return { node: nodes[0], offset: 0 }
    }

    /**
     * Map a range END offset to the text node holding the character before it.
     * Unlike locatePosition, a boundary immediately after a mark stays inside
     * that mark, so a saved segment is recognized as already highlighted.
     */
    function locateEndPosition(nodes, starts, combined, pos) {
      if (nodes.length === 0) return { node: null, offset: 0 }
      if (pos <= 0) return { node: nodes[0], offset: 0 }
      if (pos >= combined.length) {
        const last = nodes[nodes.length - 1]
        return { node: last, offset: last.nodeValue.length }
      }
      for (let i = nodes.length - 1; i >= 0; i -= 1) {
        const start = starts[i]
        const end = start + nodes[i].nodeValue.length
        if (start < pos && pos <= end) return { node: nodes[i], offset: pos - start }
      }
      return { node: nodes[0], offset: 0 }
    }

    /** Find the requested non-overlapping occurrence of a text segment. */
    function findOccurrence(combined, text, occurrence) {
      let from = 0
      let found = 0
      while (true) {
        const index = combined.indexOf(text, from)
        if (index === -1) return -1
        if (found === (occurrence || 0)) return index
        found += 1
        from = index + text.length
      }
    }

    /** Count non-overlapping occurrences of a text segment before a given offset. */
    function occurrenceBefore(combined, text, before) {
      let from = 0
      let count = 0
      while (true) {
        const index = combined.indexOf(text, from)
        if (index === -1 || index >= before) return count
        count += 1
        from = index + text.length
      }
    }

    /** Whether an element participates in inline flow rather than starting a block. */
    function isInlineDisplay(display) {
      return !display || display === 'contents' || display === 'ruby' || display.startsWith('inline')
    }

    /** Elements that must never be crossed by one <mark> wrapper. */
    function isSegmentBoundary(el) {
      if (!el) return false
      if (el.tagName === 'CODE' || el.tagName === 'PRE') return true
      if (typeof el.matches === 'function' && el.matches('[data-highlight-id]')) return true
      return !isInlineDisplay(window.getComputedStyle(el).display)
    }

    /**
     * Layout boundaries between a text node and its chat node, outermost first.
     * Code elements are boundaries too, so a selection crossing into inline code
     * keeps the code pill's own background and wraps only its text.
     */
    function blockPathOf(node, seat) {
      const path = []
      let el = asElement(node)
      while (el && el !== seat) {
        if (isSegmentBoundary(el)) path.push(el)
        el = el.parentElement
      }
      path.reverse()
      return path
    }

    function sameBlockPath(a, b) {
      if (a.length !== b.length) return false
      for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false
      return true
    }

    /** Whether a block-level element sits strictly between two text nodes. */
    function hasBlockElementBetween(a, b, seat) {
      const walker = document.createTreeWalker(seat, NodeFilter.SHOW_ELEMENT)
      let el
      while ((el = walker.nextNode())) {
        if (!(a.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue
        if (!(el.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)) continue
        if (isSegmentBoundary(el)) return true
      }
      return false
    }

    /** The part of a live range that falls inside one text node, if any. */
    function intersectTextNode(range, node) {
      const length = node.nodeValue.length
      let start = 0
      let end = length
      if (range.startContainer === node) {
        start = Math.max(0, Math.min(range.startOffset, length))
      } else if (range.comparePoint(node, 0) < 0) {
        return null
      }
      if (range.endContainer === node) {
        end = Math.max(0, Math.min(range.endOffset, length))
      } else if (range.comparePoint(node, length) > 0) {
        return null
      }
      if (start >= end) return null
      return { start, end }
    }

    /**
     * Split one selection into wrappable pieces. A piece never crosses a block
     * boundary, so its <mark> stays valid and highlighting can span paragraphs
     * without moving content from one block into another.
     */
    function rangeSegments(range, seat) {
      const model = buildTextModel(seat)
      const pieces = []
      for (let i = 0; i < model.nodes.length; i += 1) {
        const node = model.nodes[i]
        const hit = intersectTextNode(range, node)
        if (hit === null) continue
        const path = blockPathOf(node, seat)
        const last = pieces[pieces.length - 1]
        const globalStart = model.starts[i] + hit.start
        const globalEnd = model.starts[i] + hit.end
        if (last && sameBlockPath(last.path, path)
          && !hasBlockElementBetween(last.endNode, node, seat)) {
          last.endNode = node
          last.endOffset = hit.end
          last.globalEnd = globalEnd
        } else {
          pieces.push({
            startNode: node,
            startOffset: hit.start,
            endNode: node,
            endOffset: hit.end,
            globalStart,
            globalEnd,
            path,
          })
        }
      }
      return pieces.map(piece => {
        const text = model.combined.slice(piece.globalStart, piece.globalEnd)
        const segmentRange = document.createRange()
        segmentRange.setStart(piece.startNode, piece.startOffset)
        segmentRange.setEnd(piece.endNode, piece.endOffset)
        return {
          range: segmentRange,
          text,
          occurrence: occurrenceBefore(model.combined, text, piece.globalStart),
        }
      }).filter(segment => segment.text.trim() !== '')
    }

    /** Wrap a DOM range in a mark element, preserving text and falling back to extraction. */
    function wrapRange(range, mark) {
      try {
        range.surroundContents(mark)
      } catch {
        const fragment = range.extractContents()
        mark.appendChild(fragment)
        range.insertNode(mark)
      }
    }

    function unwrapMark(mark) {
      const parent = mark.parentNode
      if (!parent) return
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark)
      parent.removeChild(mark)
    }

    /** Whether two DOM ranges overlap (inclusive of touching boundaries). */
    function rangesIntersect(a, b) {
      return a.compareBoundaryPoints(Range.END_TO_START, b) >= 0
        && b.compareBoundaryPoints(Range.END_TO_START, a) >= 0
    }

    /** Every highlight mark whose content intersects the given range. */
    function marksIntersectingRange(range) {
      const ancestor = range.commonAncestorContainer
      const container = ancestor.nodeType === 1 ? ancestor : ancestor.parentElement
      const marks = new Set()
      const ancestorEl = asElement(ancestor)
      const containing = ancestorEl ? ancestorEl.closest('[data-highlight-id]') : null
      if (containing) marks.add(containing)
      if (container) container.querySelectorAll('[data-highlight-id]').forEach(mark => marks.add(mark))
      const result = []
      for (const mark of marks) {
        const markRange = document.createRange()
        markRange.selectNodeContents(mark)
        if (rangesIntersect(range, markRange)) result.push(mark)
      }
      return result
    }

    function makeMark(record) {
      const mark = document.createElement('mark')
      mark.setAttribute('data-highlight-id', record.id)
      mark.setAttribute('data-highlight-color', record.color)
      mark.setAttribute('data-highlight-style', record.style === 'wavy' ? 'wavy' : 'fill')
      return mark
    }

    /** Re-anchor a legacy single-range record by locating its text at its occurrence index. */
    function applyLegacyRecord(seat, record) {
      if (!record.text) return false
      const nodes = flattenTextNodes(seat)
      let combined = ''
      const starts = []
      for (const node of nodes) {
        starts.push(combined.length)
        combined += node.nodeValue
      }
      let from = 0
      let found = 0
      while (true) {
        const index = combined.indexOf(record.text, from)
        if (index === -1) return false
        if (found === record.occurrence) {
          const start = locatePosition(nodes, starts, combined, index)
          const end = locatePosition(nodes, starts, combined, index + record.text.length)
          if (start.node === null || end.node === null) return false
          const range = document.createRange()
          range.setStart(start.node, start.offset)
          range.setEnd(end.node, end.offset)
          wrapRange(range, makeMark(record))
          return true
        }
        found += 1
        from = index + record.text.length
      }
    }

    /** Re-anchor one record, wrapping each of its block-safe segments. */
    function applySegmentRecord(seat, record) {
      let wrapped = false
      for (const segment of record.segments) {
        if (!segment || typeof segment.text !== 'string' || segment.text.trim() === '') continue
        const model = buildTextModel(seat)
        const start = findOccurrence(model.combined, segment.text, segment.occurrence || 0)
        if (start === -1) continue
        const end = start + segment.text.length
        const startPos = locatePosition(model.nodes, model.starts, model.combined, start)
        const endPos = locateEndPosition(model.nodes, model.starts, model.combined, end)
        if (startPos.node === null || endPos.node === null) continue
        const range = document.createRange()
        range.setStart(startPos.node, startPos.offset)
        range.setEnd(endPos.node, endPos.offset)
        if (range.collapsed) continue
        for (const piece of rangeSegments(range, seat)) {
          const pieceRange = piece.range
          if (pieceRange.collapsed) continue
          const startMark = asElement(pieceRange.startContainer)?.closest('[data-highlight-id]') ?? null
          const endMark = asElement(pieceRange.endContainer)?.closest('[data-highlight-id]') ?? null
          if (startMark && startMark === endMark
            && startMark.getAttribute('data-highlight-id') === record.id) continue
          wrapRange(pieceRange, makeMark(record))
          wrapped = true
        }
      }
      return wrapped
    }

    function applyRecord(seat, record) {
      if (Array.isArray(record.segments) && record.segments.length > 0) {
        return applySegmentRecord(seat, record)
      }
      if (seat.querySelector('[data-highlight-id="' + record.id + '"]')) return true
      return applyLegacyRecord(seat, record)
    }

    /** Capture, wrap, and persist one highlight for a live selection range. */
    function applyHighlightFromRange(sessionId, range, color, style) {
      if (!range || range.collapsed) return null
      const source = range.startContainer ? textSourceOf(range.startContainer) : null
      const seat = source ? source.closest('[data-chat-node-key]') : null
      const nodeKey = seat ? seat.getAttribute('data-chat-node-key') : null
      if (!nodeKey) return null
      if (range.toString().trim() === '') return null

      // Remove any existing highlight overlapping this selection so marks never nest.
      const overlapping = marksIntersectingRange(range)
      let removedIds = new Set()
      for (const mark of overlapping) {
        removedIds.add(mark.getAttribute('data-highlight-id'))
        unwrapMark(mark)
      }
      if (removedIds.size > 0) {
        writeRecords(sessionId, recordsFor(sessionId).filter(record => !removedIds.has(record.id)))
      }

      const segments = rangeSegments(range, seat)
      if (segments.length === 0) return null
      const text = segments.map(segment => segment.text).join('\n')
      if (text.trim() === '') return null

      const record = {
        id: uid(), nodeKey, sessionId, color, style: style === 'wavy' ? 'wavy' : 'fill', text,
        createdAt: Date.now(),
        segments: segments.map(segment => ({ text: segment.text, occurrence: segment.occurrence })),
      }
      for (const segment of segments) wrapRange(segment.range, makeMark(record))
      const records = recordsFor(sessionId)
      records.push(record)
      writeRecords(sessionId, records)
      bumpStore()
      return record
    }

    function removeHighlight(id, sessionId) {
      document.querySelectorAll('[data-highlight-id="' + id + '"]').forEach(unwrapMark)
      writeRecords(sessionId, recordsFor(sessionId).filter(record => record.id !== id))
      bumpStore()
    }

    function recolorHighlight(id, sessionId, changes) {
      const nextColor = changes && changes.color
      const nextStyle = changes && changes.style
      document.querySelectorAll('[data-highlight-id="' + id + '"]').forEach(mark => {
        if (nextColor) mark.setAttribute('data-highlight-color', nextColor)
        if (nextStyle) mark.setAttribute('data-highlight-style', nextStyle === 'wavy' ? 'wavy' : 'fill')
      })
      writeRecords(sessionId, recordsFor(sessionId).map(record => {
        if (record.id !== id) return record
        const updated = { ...record }
        if (nextColor) updated.color = nextColor
        if (nextStyle) updated.style = nextStyle === 'wavy' ? 'wavy' : 'fill'
        return updated
      }))
      bumpStore()
    }

    function clearAll(sessionId) {
      const seats = document.querySelectorAll('[data-chat-node-key]')
      for (const seat of seats) {
        if (sessionIdOf(seat) !== sessionId) continue
        seat.querySelectorAll('[data-highlight-id]').forEach(unwrapMark)
      }
      writeRecords(sessionId, [])
      bumpStore()
    }

    /** Re-apply stored highlights to every visible message node (idempotent). */
    function syncHighlights() {
      const all = readAll()
      const seats = document.querySelectorAll('[data-chat-node-key]')
      for (const seat of seats) {
        if (!seat.isConnected) continue
        const nodeKey = seat.getAttribute('data-chat-node-key')
        const sessionId = sessionIdOf(seat)
        if (!sessionId) continue
        const records = all[sessionId]
        if (!Array.isArray(records)) continue
        for (const record of records) {
          if (record.nodeKey !== nodeKey) continue
          applyRecord(seat, record)
        }
      }
    }

    /* ------------------------------------------------------------------ *
     * Native popover shown when an existing highlight mark is clicked.
     * ------------------------------------------------------------------ */
    let popoverEl = null
    let popoverCleanup = null

    function closePopover() {
      if (popoverCleanup) { popoverCleanup(); popoverCleanup = null }
      if (popoverEl) { popoverEl.remove(); popoverEl = null }
    }

    function openPopover(mark, sessionId, t) {
      closePopover()
      const id = mark.getAttribute('data-highlight-id')
      if (!id) return
      const rect = mark.getBoundingClientRect()

      const el = document.createElement('div')
      el.className = 'dsh-hl-popover'
      el.setAttribute('role', 'menu')
      el.setAttribute('aria-label', t('highlight'))

      const swatches = document.createElement('div')
      swatches.className = 'dsh-hl-popover-swatches'
      for (const color of COLORS) {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'dsh-hl-swatch'
        button.setAttribute('data-color', color)
        button.setAttribute('role', 'menuitem')
        button.setAttribute('aria-label', t(color))
        button.title = t(color)
        button.addEventListener('click', () => {
          recolorHighlight(id, sessionId, { color })
          closePopover()
        })
        swatches.appendChild(button)
      }
      el.appendChild(swatches)

      const actions = document.createElement('div')
      actions.className = 'dsh-hl-popover-actions'

      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'dsh-hl-popover-btn'
      remove.setAttribute('role', 'menuitem')
      remove.textContent = t('remove')
      remove.addEventListener('click', () => {
        removeHighlight(id, sessionId)
        closePopover()
      })
      actions.appendChild(remove)

      const clearAllButton = document.createElement('button')
      clearAllButton.type = 'button'
      clearAllButton.className = 'dsh-hl-popover-btn'
      clearAllButton.setAttribute('role', 'menuitem')
      clearAllButton.textContent = t('clearAll')
      clearAllButton.addEventListener('click', () => {
        clearAll(sessionId)
        closePopover()
      })
      actions.appendChild(clearAllButton)

      el.appendChild(actions)
      document.body.appendChild(el)
      popoverEl = el

      // Position above or below the mark, clamped to the viewport.
      const popRect = el.getBoundingClientRect()
      let left = rect.left
      let top = rect.bottom + 6
      if (top + popRect.height > window.innerHeight - 8) top = rect.top - popRect.height - 6
      if (left + popRect.width > window.innerWidth - 8) left = window.innerWidth - popRect.width - 8
      if (left < 8) left = 8
      if (top < 8) top = 8
      el.style.left = left + 'px'
      el.style.top = top + 'px'

      const onDocPointerDown = (event) => {
        if (event.target instanceof Element && event.target.closest('.dsh-hl-popover')) return
        closePopover()
      }
      const onScrollResize = () => closePopover()
      // Defer so the click that opened the popover does not immediately close it.
      setTimeout(() => {
        if (popoverEl !== el) return
        document.addEventListener('pointerdown', onDocPointerDown, true)
      }, 0)
      window.addEventListener('scroll', onScrollResize, true)
      window.addEventListener('resize', onScrollResize)
      popoverCleanup = () => {
        document.removeEventListener('pointerdown', onDocPointerDown, true)
        window.removeEventListener('scroll', onScrollResize, true)
        window.removeEventListener('resize', onScrollResize)
      }
    }

    /* ------------------------------------------------------------------ *
     * Selection palette (native DOM) — appears on text selection.
     * Independent of the host's single-winner text-interaction gesture so it
     * coexists with the built-in Quote action instead of competing for it.
     * ------------------------------------------------------------------ */
    let selectionPaletteEl = null
    let selectionPaletteCleanup = null

    function closeSelectionPalette() {
      if (selectionPaletteCleanup) { selectionPaletteCleanup(); selectionPaletteCleanup = null }
      if (selectionPaletteEl) { selectionPaletteEl.remove(); selectionPaletteEl = null }
    }

    function readValidSelection() {
      const selection = document.getSelection()
      if (!selection || selection.rangeCount === 0) return null
      const items = []
      for (let index = 0; index < selection.rangeCount; index += 1) {
        const range = selection.getRangeAt(index)
        if (range.collapsed || range.toString().trim() === '') continue
        const startEl = asElement(range.startContainer)
        const source = startEl ? startEl.closest('[data-text-interaction-source]') : null
        if (!source || source.closest('[data-text-interaction-exclude]')) continue
        const sessionId = sessionIdOf(source)
        if (!sessionId) continue
        items.push({ range: range.cloneRange(), sessionId })
      }
      if (items.length === 0) return null
      return { items }
    }

    /** Copy the current browser selection to the clipboard; resolves true on success. */
    async function copySelectionText() {
      const selection = document.getSelection()
      const text = selection ? selection.toString() : ''
      if (text === '') return false
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
          await navigator.clipboard.writeText(text)
          return true
        } catch { /* fall through to the legacy path */ }
      }
      const area = document.createElement('textarea')
      area.value = text
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      let ok = false
      try { ok = document.execCommand('copy') } catch { ok = false }
      area.remove()
      return ok
    }

    let toastEl = null
    let toastTimer = null

    /** Briefly show a small confirmation pill near the selection (or bottom-center). */
    function showToast(message, anchor) {
      if (toastEl !== null) { toastEl.remove(); toastEl = null }
      if (toastTimer !== null) { clearTimeout(toastTimer); toastTimer = null }
      const el = document.createElement('div')
      el.className = 'dsh-hl-toast'
      el.textContent = message
      document.body.appendChild(el)
      const width = el.offsetWidth
      const height = el.offsetHeight
      let left = window.innerWidth / 2 - width / 2
      let top = window.innerHeight - height - 24
      if (anchor) {
        left = Math.min(Math.max(8, anchor.left), window.innerWidth - width - 8)
        top = anchor.top - height - 8
        if (top < 8) top = anchor.bottom + 8
      }
      el.style.left = left + 'px'
      el.style.top = top + 'px'
      toastEl = el
      toastTimer = setTimeout(() => {
        toastEl = null
        toastTimer = null
        el.classList.add('is-leaving')
        setTimeout(() => { el.remove() }, 220)
      }, 1300)
    }

    function showSelectionPalette(t) {
      const found = readValidSelection()
      if (!found) { closeSelectionPalette(); return }
      closeSelectionPalette()

      const { items } = found
      const lastRange = items[items.length - 1].range
      const rects = lastRange.getClientRects()
      const rect = rects.length > 0 ? rects[rects.length - 1] : lastRange.getBoundingClientRect()

      let existingId = null
      let existingSessionId = null
      if (items.length === 1) {
        const onlyRange = items[0].range
        const startMark = asElement(onlyRange.startContainer)?.closest('[data-highlight-id]') ?? null
        const endMark = asElement(onlyRange.endContainer)?.closest('[data-highlight-id]') ?? null
        if (startMark && endMark
          && startMark.getAttribute('data-highlight-id') === endMark.getAttribute('data-highlight-id')) {
          existingId = startMark.getAttribute('data-highlight-id')
          existingSessionId = items[0].sessionId
        }
      }

      const el = document.createElement('div')
      el.className = 'dsh-hl-surface'
      el.setAttribute('role', 'toolbar')
      el.setAttribute('aria-label', t('highlight'))

      const apply = (color, style) => {
        if (existingId) recolorHighlight(existingId, existingSessionId, { color, style })
        else {
          for (const item of items) applyHighlightFromRange(item.sessionId, item.range, color, style)
        }
        document.getSelection()?.removeAllRanges()
        closeSelectionPalette()
      }
      const stop = (event) => { event.preventDefault() }

      // Row 1: filled highlight swatches.
      const fillRow = document.createElement('div')
      fillRow.className = 'dsh-hl-row'
      const fillLabel = document.createElement('span')
      fillLabel.className = 'dsh-hl-row-label'
      fillLabel.textContent = t('fill')
      fillRow.appendChild(fillLabel)
      for (const color of COLORS) {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'dsh-hl-swatch'
        button.setAttribute('data-color', color)
        button.title = t(color)
        button.setAttribute('aria-label', t(color))
        button.addEventListener('pointerdown', stop)
        button.addEventListener('click', () => apply(color, 'fill'))
        fillRow.appendChild(button)
      }
      const copyButton = document.createElement('button')
      copyButton.type = 'button'
      copyButton.className = 'dsh-hl-copy'
      copyButton.title = t('copy')
      copyButton.setAttribute('aria-label', t('copy'))
      copyButton.textContent = t('copy')
      copyButton.addEventListener('pointerdown', stop)
      copyButton.addEventListener('click', () => {
        copySelectionText().then((ok) => { if (ok) showToast(t('copied'), rect) })
        closeSelectionPalette()
      })
      fillRow.appendChild(copyButton)
      el.appendChild(fillRow)

      // Row 2: wavy underline swatches (click a square to get that color's squiggle).
      const wavyRow = document.createElement('div')
      wavyRow.className = 'dsh-hl-row'
      const wavyLabel = document.createElement('span')
      wavyLabel.className = 'dsh-hl-row-label'
      wavyLabel.textContent = t('wavyShort')
      wavyRow.appendChild(wavyLabel)
      for (const color of COLORS) {
        const hex = SWATCH_COLORS[color] || '#facc15'
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'dsh-hl-wavy'
        button.setAttribute('data-color', color)
        button.title = t('wavy') + ' · ' + t(color)
        button.setAttribute('aria-label', t(color) + ' ' + t('wavy'))
        button.innerHTML = '<svg width="18" height="10" viewBox="0 0 18 10" aria-hidden="true">'
          + '<path d="M1 7 Q3.5 2 6 7 T11 7 T16 7" fill="none" stroke="' + hex + '" '
          + 'stroke-width="2" stroke-linecap="round"/></svg>'
        button.addEventListener('pointerdown', stop)
        button.addEventListener('click', () => apply(color, 'wavy'))
        wavyRow.appendChild(button)
      }
      el.appendChild(wavyRow)

      if (existingId) {
        const remove = document.createElement('button')
        remove.type = 'button'
        remove.className = 'dsh-hl-remove'
        remove.textContent = t('remove')
        remove.addEventListener('pointerdown', stop)
        remove.addEventListener('click', () => {
          removeHighlight(existingId, existingSessionId)
          document.getSelection()?.removeAllRanges()
          closeSelectionPalette()
        })
        el.appendChild(remove)
      }

      document.body.appendChild(el)
      selectionPaletteEl = el

      // Position below the selection, centered and clamped; above when no room.
      const popRect = el.getBoundingClientRect()
      let left = (rect.left + rect.right - popRect.width) / 2
      let top = rect.bottom + 8
      if (top + popRect.height > window.innerHeight - 8) top = rect.top - popRect.height - 8
      left = Math.max(8, Math.min(left, window.innerWidth - popRect.width - 8))
      top = Math.max(8, Math.min(top, window.innerHeight - popRect.height - 8))
      el.style.left = left + 'px'
      el.style.top = top + 'px'

      const onDocPointerDown = (event) => {
        if (event.target instanceof Element && el.contains(event.target)) return
        closeSelectionPalette()
      }
      const onKeyDown = (event) => { if (event.key === 'Escape') closeSelectionPalette() }
      const onScrollResize = () => closeSelectionPalette()
      document.addEventListener('pointerdown', onDocPointerDown, true)
      document.addEventListener('keydown', onKeyDown, true)
      window.addEventListener('scroll', onScrollResize, true)
      window.addEventListener('resize', onScrollResize)
      selectionPaletteCleanup = () => {
        document.removeEventListener('pointerdown', onDocPointerDown, true)
        document.removeEventListener('keydown', onKeyDown, true)
        window.removeEventListener('scroll', onScrollResize, true)
        window.removeEventListener('resize', onScrollResize)
      }
    }

    /** Composer dock control to clear every highlight in the current session. */
    function ClearAllDockButton({ sessionId, t }) {
      React.useSyncExternalStore(subscribeStore, storeSnapshot)
      const count = sessionId ? recordsFor(sessionId).length : 0
      if (count === 0) return null
      return h('button', {
        type: 'button',
        className: 'dsh-hl-clear-dock',
        onClick: () => { if (sessionId) clearAll(sessionId) },
      }, t('clearAll'))
    }

    /* ------------------------------------------------------------------ *
     * Left-sidebar panel: searchable list of every highlight, click to jump.
     * ------------------------------------------------------------------ */
    let platform = null

    /** A small swatch previewing the record's fill color or wavy line. */
    function styleSwatch(record) {
      const color = SWATCH_COLORS[record.color] || '#facc15'
      if ((record.style || 'fill') === 'wavy') {
        return h('svg', {
          className: 'dsh-hl-item-swatch', width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': true,
        }, h('path', {
          d: 'M1 10 Q3.5 5 6 10 T11 10 T16 10', fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linecap': 'round',
        }))
      }
      return h('span', { className: 'dsh-hl-item-swatch', style: { background: color } })
    }

    /** The sidebar entry glyph; the sidebar owns the row, label, and selection. */
    function HighlightsIcon({ size }) {
      const s = size || 16
      return h('svg', {
        width: s, height: s, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true, style: { display: 'block' },
      },
        h('path', { d: 'M2 13.5h12', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round' }),
        h('path', { d: 'M3.5 10.5 10 4l2 2-6.5 6.5H3.5z', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linejoin': 'round' }),
        h('path', { d: 'M9 5l2 2', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linecap': 'round' }),
      )
    }

    /** Open the highlighted session and scroll its message into view. */
    async function jumpToHighlight(sessionId, record) {
      if (platform === null || !record) return
      const workspace = platform.get('uiWorkspace')
      if (!workspace || typeof workspace.openSession !== 'function') return
      try { workspace.openSession(sessionId) } catch { return }

      const attr = (value) => String(value).replace(/["\\]/g, '\\$&')
      const selector = `[data-conversation-session="${attr(sessionId)}"] `
        + `[data-chat-node-key="${attr(record.nodeKey)}"]`
      const find = () => document.querySelector(selector)
      const settle = (ms) => new Promise(resolve => setTimeout(resolve, ms))

      let el = find()
      const deadline = Date.now() + 1600
      while (el === null && Date.now() < deadline) { await settle(120); el = find() }

      // Older highlights may sit outside the loaded window: page older history, bounded.
      if (el === null) {
        const sessions = platform.get('sessions')
        const binding = sessions && typeof sessions.binding === 'function'
          ? sessions.binding(sessionId) : undefined
        for (let attempt = 0; attempt < 6 && el === null; attempt++) {
          if (binding && binding.session && typeof binding.session.loadOlder === 'function') {
            try { await binding.session.loadOlder() } catch { break }
          }
          for (let i = 0; i < 4 && el === null; i++) { await settle(150); el = find() }
        }
      }

      if (el === null) return
      try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }) } catch { el.scrollIntoView() }
      el.classList.add('dsh-hl-jump-flash')
      setTimeout(() => { el.classList.remove('dsh-hl-jump-flash') }, 1400)
    }

    /** Root-scoped main panel listing every highlight, filterable by text or time. */
    function HighlightsPanel({ t }) {
      const version = React.useSyncExternalStore(subscribeStore, storeSnapshot)
      const [query, setQuery] = React.useState('')

      const items = React.useMemo(() => {
        const needle = query.trim().toLowerCase()
        const list = []
        for (const sessionId of Object.keys(state)) {
          const records = state[sessionId]
          if (!Array.isArray(records)) continue
          for (const record of records) {
            const time = highlightTime(record)
            const timeText = formatHighlightTime(time)
            if (needle !== ''
              && !String(record.text || '').toLowerCase().includes(needle)
              && !timeText.includes(needle)) continue
            list.push({ sessionId, record, time, timeText })
          }
        }
        return list.sort((a, b) => (b.time || 0) - (a.time || 0))
      }, [version, query])

      const sessionsStore = platform !== null ? platform.get('sessions') : null
      const sessionMap = sessionsStore && sessionsStore.list
        ? sessionsStore.list.getSnapshot().byId : {}
      const titleOf = (sessionId) => {
        const row = sessionMap[sessionId]
        return (row && row.displayTitle) || String(sessionId)
      }

      return h('div', { className: 'dsh-hl-panel' },
        h('div', { className: 'dsh-hl-panel-head' },
          h('h2', { className: 'dsh-hl-panel-title' }, t('panel')),
          h('input', {
            className: 'dsh-hl-search',
            type: 'search',
            placeholder: t('searchPlaceholder'),
            value: query,
            onChange: (event) => setQuery(event.target.value),
          }),
        ),
        h('div', { className: 'dsh-hl-list' },
          items.length === 0
            ? h('div', { className: 'dsh-hl-empty' }, t('noMatches'))
            : items.map((item, index) => h('button', {
              key: item.sessionId + ':' + item.record.id + ':' + index,
              type: 'button',
              className: 'dsh-hl-item',
              title: item.record.text + (item.timeText ? '\n' + item.timeText : ''),
              onClick: () => { void jumpToHighlight(item.sessionId, item.record) },
            },
            styleSwatch(item.record),
            h('span', { className: 'dsh-hl-item-text' }, item.record.text),
            h('span', { className: 'dsh-hl-item-meta' },
              item.timeText ? h('span', { className: 'dsh-hl-item-time' }, item.timeText) : null,
              h('span', { className: 'dsh-hl-item-session' }, titleOf(item.sessionId)),
            ),
            )),
        ),
      )
    }

    /* ------------------------------------------------------------------ *
     * Stylesheet.
     * ------------------------------------------------------------------ */
    const CSS_TEXT = [
      'mark[data-highlight-id]{border-radius:2px;padding:0 1px;cursor:pointer;color:inherit;box-decoration-break:clone;-webkit-box-decoration-break:clone;}',
      /* Filled highlights, light palette. */
      'mark[data-highlight-style="fill"][data-highlight-color="yellow"]{background:rgba(250,204,21,.45);}',
      'mark[data-highlight-style="fill"][data-highlight-color="green"]{background:rgba(74,222,128,.40);}',
      'mark[data-highlight-style="fill"][data-highlight-color="blue"]{background:rgba(96,165,250,.42);}',
      'mark[data-highlight-style="fill"][data-highlight-color="red"]{background:rgba(248,113,113,.40);}',
      'mark[data-highlight-style="fill"][data-highlight-color="orange"]{background:rgba(251,146,60,.42);}',
      'mark[data-highlight-style="fill"][data-highlight-color="purple"]{background:rgba(167,139,250,.45);}',
      /* Filled highlights, dark palette: opaque vivid marker with dark ink. */
      'body[data-ds-dark-theme] mark[data-highlight-style="fill"]{color:#151515;}',
      'body[data-ds-dark-theme] mark[data-highlight-style="fill"][data-highlight-color="yellow"]{background:#fde047;}',
      'body[data-ds-dark-theme] mark[data-highlight-style="fill"][data-highlight-color="green"]{background:#4ade80;}',
      'body[data-ds-dark-theme] mark[data-highlight-style="fill"][data-highlight-color="blue"]{background:#60a5fa;}',
      'body[data-ds-dark-theme] mark[data-highlight-style="fill"][data-highlight-color="red"]{background:#f87171;}',
      'body[data-ds-dark-theme] mark[data-highlight-style="fill"][data-highlight-color="orange"]{background:#fb923c;}',
      'body[data-ds-dark-theme] mark[data-highlight-style="fill"][data-highlight-color="purple"]{background:#a78bfa;}',
      /* Keep filled marks readable when they wrap or sit inside inline code / code blocks. */
      'body[data-ds-dark-theme] mark[data-highlight-style="fill"] *{color:#151515 !important;}',
      'body[data-ds-dark-theme] mark[data-highlight-style="fill"] code,'
        + 'body[data-ds-dark-theme] mark[data-highlight-style="fill"] pre,'
        + 'body[data-ds-dark-theme] mark[data-highlight-style="fill"] code *,'
        + 'body[data-ds-dark-theme] mark[data-highlight-style="fill"] pre *'
        + '{color:var(--dsw-alias-label-primary) !important;}',
      /* Inside code, let the code surface show through a tinted mark. */
      'body[data-ds-dark-theme] code mark[data-highlight-style="fill"],'
        + 'body[data-ds-dark-theme] pre mark[data-highlight-style="fill"],'
        + 'body[data-ds-dark-theme] code mark[data-highlight-style="fill"] *,'
        + 'body[data-ds-dark-theme] pre mark[data-highlight-style="fill"] *'
        + '{color:var(--dsw-alias-label-primary) !important;}',
      'body[data-ds-dark-theme] code mark[data-highlight-style="fill"][data-highlight-color="yellow"],'
        + 'body[data-ds-dark-theme] pre mark[data-highlight-style="fill"][data-highlight-color="yellow"]'
        + '{background:rgba(250,204,21,.35);}',
      'body[data-ds-dark-theme] code mark[data-highlight-style="fill"][data-highlight-color="green"],'
        + 'body[data-ds-dark-theme] pre mark[data-highlight-style="fill"][data-highlight-color="green"]'
        + '{background:rgba(74,222,128,.35);}',
      'body[data-ds-dark-theme] code mark[data-highlight-style="fill"][data-highlight-color="blue"],'
        + 'body[data-ds-dark-theme] pre mark[data-highlight-style="fill"][data-highlight-color="blue"]'
        + '{background:rgba(96,165,250,.35);}',
      'body[data-ds-dark-theme] code mark[data-highlight-style="fill"][data-highlight-color="red"],'
        + 'body[data-ds-dark-theme] pre mark[data-highlight-style="fill"][data-highlight-color="red"]'
        + '{background:rgba(248,113,113,.35);}',
      'body[data-ds-dark-theme] code mark[data-highlight-style="fill"][data-highlight-color="orange"],'
        + 'body[data-ds-dark-theme] pre mark[data-highlight-style="fill"][data-highlight-color="orange"]'
        + '{background:rgba(251,146,60,.35);}',
      'body[data-ds-dark-theme] code mark[data-highlight-style="fill"][data-highlight-color="purple"],'
        + 'body[data-ds-dark-theme] pre mark[data-highlight-style="fill"][data-highlight-color="purple"]'
        + '{background:rgba(167,139,250,.35);}',
      /* Wavy underline style: no fill, colored squiggle. */
      'mark[data-highlight-style="wavy"]{background:none;text-decoration-line:underline;text-decoration-style:wavy;text-decoration-thickness:2px;text-underline-offset:3px;}',
      'mark[data-highlight-style="wavy"][data-highlight-color="yellow"]{text-decoration-color:#eab308;}',
      'mark[data-highlight-style="wavy"][data-highlight-color="green"]{text-decoration-color:#22c55e;}',
      'mark[data-highlight-style="wavy"][data-highlight-color="blue"]{text-decoration-color:#3b82f6;}',
      'mark[data-highlight-style="wavy"][data-highlight-color="red"]{text-decoration-color:#ef4444;}',
      'mark[data-highlight-style="wavy"][data-highlight-color="orange"]{text-decoration-color:#f97316;}',
      'mark[data-highlight-style="wavy"][data-highlight-color="purple"]{text-decoration-color:#8b5cf6;}',
      'body[data-ds-dark-theme] mark[data-highlight-style="wavy"][data-highlight-color="yellow"]{text-decoration-color:#fde047;}',
      'body[data-ds-dark-theme] mark[data-highlight-style="wavy"][data-highlight-color="green"]{text-decoration-color:#4ade80;}',
      'body[data-ds-dark-theme] mark[data-highlight-style="wavy"][data-highlight-color="blue"]{text-decoration-color:#60a5fa;}',
      'body[data-ds-dark-theme] mark[data-highlight-style="wavy"][data-highlight-color="red"]{text-decoration-color:#f87171;}',
      'body[data-ds-dark-theme] mark[data-highlight-style="wavy"][data-highlight-color="orange"]{text-decoration-color:#fb923c;}',
      'body[data-ds-dark-theme] mark[data-highlight-style="wavy"][data-highlight-color="purple"]{text-decoration-color:#c084fc;}',
      '@media (hover:hover){mark[data-highlight-id]:hover{filter:brightness(.93);}}',
      '.dsh-hl-surface{position:fixed;z-index:1000;display:flex;flex-direction:column;align-items:stretch;gap:6px;padding:7px 9px;border-radius:12px;background:var(--dsw-alias-button-floating-fill);box-shadow:var(--dsw-elevation-panel);border:.5px solid var(--dsw-alias-border-l3);}',
      '.dsh-hl-row{display:flex;align-items:center;gap:6px;}',
      '.dsh-hl-row-label{flex:none;min-width:30px;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xs-13);}',
      '.dsh-hl-wavy{width:22px;height:16px;border:none;background:none;padding:0;cursor:pointer;flex:none;display:flex;align-items:center;justify-content:center;border-radius:4px;}',
      '@media (hover:hover){.dsh-hl-wavy:hover{background:var(--dsw-alias-interactive-bg-hover);}}',
      '.dsh-hl-swatch{width:18px;height:18px;border-radius:50%;border:1.5px solid var(--dsw-alias-border-l2);padding:0;cursor:pointer;flex:none;background-clip:padding-box;}',
      '.dsh-hl-swatch[data-color="yellow"]{background:#facc15;}',
      '.dsh-hl-swatch[data-color="green"]{background:#4ade80;}',
      '.dsh-hl-swatch[data-color="blue"]{background:#60a5fa;}',
      '.dsh-hl-swatch[data-color="red"]{background:#f87171;}',
      '.dsh-hl-swatch[data-color="orange"]{background:#fb923c;}',
      '.dsh-hl-swatch[data-color="purple"]{background:#a78bfa;}',
      '.dsh-hl-swatch:focus-visible{outline:1.5px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px;}',
      '.dsh-hl-remove{border:none;background:none;cursor:pointer;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xs-13);padding:0 2px;white-space:nowrap;}',
      '.dsh-hl-remove:hover{color:var(--dsw-alias-state-error-primary);}',
      '.dsh-hl-copy{border:none;background:none;cursor:pointer;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xs-13);padding:0 4px;white-space:nowrap;}',
      '@media (hover:hover){.dsh-hl-copy:hover{color:var(--dsw-alias-brand-primary);}}',
      '.dsh-hl-toast{position:fixed;z-index:2000;padding:5px 12px;border-radius:999px;background:var(--dsw-alias-label-primary);color:var(--dsw-alias-bg-base);font:var(--dsw-font-xs-13);box-shadow:var(--dsw-elevation-panel);pointer-events:none;opacity:1;transition:opacity .2s ease;}',
      '.dsh-hl-toast.is-leaving{opacity:0;}',
      '.dsh-hl-popover{position:fixed;z-index:1000;display:flex;flex-direction:column;gap:8px;padding:8px;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-button-floating-fill);box-shadow:var(--dsw-elevation-panel);border:.5px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-primary);}',
      '.dsh-hl-popover-swatches{display:flex;gap:6px;}',
      '.dsh-hl-popover-actions{display:flex;gap:2px;}',
      '.dsh-hl-popover-btn{border:none;background:none;cursor:pointer;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xs-13);text-align:left;padding:2px 6px;border-radius:var(--dsw-radius-sm);white-space:nowrap;}',
      '.dsh-hl-popover-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);}',
      '.dsh-hl-clear-dock{border:none;background:none;cursor:pointer;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xs-13);white-space:nowrap;}',
      '.dsh-hl-clear-dock:hover{color:var(--dsw-alias-label-secondary);}',
      /* Left-sidebar highlights panel. */
      '.dsh-hl-panel{display:flex;flex-direction:column;height:100%;min-height:0;box-sizing:border-box;padding:20px 24px;gap:14px;color:var(--dsw-alias-label-primary);}',
      '.dsh-hl-panel-head{display:flex;align-items:center;gap:12px;}',
      '.dsh-hl-panel-title{margin:0;font-size:16px;font-weight:600;color:var(--dsw-alias-label-primary);}',
      '.dsh-hl-search{flex:1;min-width:0;padding:7px 10px;border-radius:var(--dsw-radius-sm);border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:13px;font-family:inherit;outline:none;}',
      '.dsh-hl-search:focus-visible{border-color:var(--dsw-alias-brand-primary);}',
      '.dsh-hl-list{display:flex;flex-direction:column;gap:6px;overflow-y:auto;min-height:0;}',
      '.dsh-hl-empty{padding:10px 4px;color:var(--dsw-alias-label-tertiary);font-size:13px;}',
      '.dsh-hl-item{display:flex;align-items:center;gap:10px;width:100%;text-align:left;padding:9px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);cursor:pointer;font-size:13px;font-family:inherit;}',
      '@media (hover:hover){.dsh-hl-item:hover{background:var(--dsw-alias-interactive-bg-hover);}}',
      '.dsh-hl-item:focus-visible{outline:1.5px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px;}',
      '.dsh-hl-item-swatch{flex:none;width:16px;height:16px;border-radius:50%;display:block;}',
      '.dsh-hl-item-text{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;}',
      '.dsh-hl-item-meta{flex:none;display:flex;flex-direction:column;align-items:flex-end;gap:2px;max-width:45%;min-width:0;}',
      '.dsh-hl-item-time{max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--dsw-alias-label-tertiary);font-size:11px;font-variant-numeric:tabular-nums;}',
      '.dsh-hl-item-session{max-width:100%;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--dsw-alias-label-tertiary);font-size:12px;}',
      '.dsh-hl-jump-flash{animation:dsh-hl-flash 1.2s ease;}',
      '@keyframes dsh-hl-flash{0%{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:3px;}100%{outline:2px solid transparent;outline-offset:3px;}}',
    ].join('\n')

    /* ------------------------------------------------------------------ *
     * Plugin body.
     * ------------------------------------------------------------------ */
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        platform = ctx

        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'highlighter: dictionaries')
        const t = ctx.locale.bind(NS)

        ctx.effect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-conversation-highlighter', '')
          style.textContent = CSS_TEXT
          document.head.appendChild(style)
          return () => { style.remove() }
        }, 'highlighter: styles')

        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock', id: 'highlighter-clear', order: 6, locale: NS,
        }, ClearAllDockButton))

        // Left-sidebar "Highlights" entry and its searchable main panel.
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: 'highlights', locale: NS,
        }, HighlightsPanel))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: 'highlights', order: 20, label: () => t('panel'), locale: NS,
        }, HighlightsIcon))

        // Independent selection palette: shows on text selection without
        // competing with the host's Quote selection gesture.
        ctx.effect(() => {
          let pointerSelecting = false
          let pointerDownInPalette = false
          const inPalette = (target) => selectionPaletteEl !== null
            && target instanceof Element && selectionPaletteEl.contains(target)
          const schedule = () => requestAnimationFrame(() => showSelectionPalette(t))
          const onPointerDown = (event) => {
            pointerSelecting = event.button === 0
            pointerDownInPalette = inPalette(event.target)
          }
          const onPointerUp = (event) => {
            const startedInside = pointerDownInPalette
            pointerDownInPalette = false
            if (!pointerSelecting) return
            pointerSelecting = false
            // Clicks inside the palette (style toggle, color, remove) must not
            // rebuild it, or the toggle state resets on every click.
            if (startedInside || inPalette(event.target)) return
            schedule()
          }
          const onKeyUp = (event) => { if (event.key === 'Shift') schedule() }
          const onSelectionChange = () => {
            const selection = document.getSelection()
            if (selection && selection.isCollapsed && selectionPaletteEl) closeSelectionPalette()
          }
          document.addEventListener('pointerdown', onPointerDown)
          document.addEventListener('pointerup', onPointerUp)
          document.addEventListener('keyup', onKeyUp)
          document.addEventListener('selectionchange', onSelectionChange)
          return () => {
            document.removeEventListener('pointerdown', onPointerDown)
            document.removeEventListener('pointerup', onPointerUp)
            document.removeEventListener('keyup', onKeyUp)
            document.removeEventListener('selectionchange', onSelectionChange)
            closeSelectionPalette()
          }
        }, 'highlighter: selection palette')

        // Re-apply stored highlights as message nodes settle (streaming ends,
        // history pages in, display-mode remounts).
        ctx.effect(() => {
          let timer = null
          const schedule = () => {
            if (timer !== null) return
            timer = setTimeout(() => { timer = null; syncHighlights() }, 300)
          }
          schedule()
          const observer = new MutationObserver(schedule)
          observer.observe(document.body, { childList: true, subtree: true, characterData: true })
          return () => {
            if (timer !== null) clearTimeout(timer)
            observer.disconnect()
          }
        }, 'highlighter: sync')

        // Clicking an existing highlight opens the recolor/remove popover.
        ctx.effect(() => {
          const onClick = (event) => {
            const target = event.target instanceof Element ? event.target : null
            if (!target) return
            if (target.closest('.dsh-hl-popover')) return
            const mark = target.closest('[data-highlight-id]')
            if (mark) {
              const sessionId = sessionIdOf(mark)
              if (sessionId) openPopover(mark, sessionId, t)
            } else {
              closePopover()
            }
          }
          document.addEventListener('click', onClick)
          return () => { document.removeEventListener('click', onClick); closePopover() }
        }, 'highlighter: popover')

        // Load persisted highlights from the Host file (localStorage fallback).
        void loadState()
      },
    }
  },
})
