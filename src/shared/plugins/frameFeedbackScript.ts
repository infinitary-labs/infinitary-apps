/** A disclosure in the sandbox, with no link back to the kept write. */
export const FRAME_FEEDBACK_SCRIPT = String.raw`
  var feedbackLayouts = new WeakMap();
  var feedbackTextSelector = "[data-inf-feedback-text]";
  function feedbackBreak(pre, style) {
    var nodes = [], ends = [], text = "";
    var walk = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT), node;
    while ((node = walk.nextNode())) {
      if (!node.length) continue;
      nodes.push(node);
      text += node.data;
      ends.push(text.length);
    }
    if (!nodes.length) return null;
    function pointAt(offset) {
      var low = 0, high = ends.length - 1;
      while (low < high) {
        var mid = Math.floor((low + high) / 2);
        if (ends[mid] < offset) low = mid + 1;
        else high = mid;
      }
      return { node: nodes[low], offset: offset - (ends[low - 1] || 0) };
    }
    var bottom = pre.getBoundingClientRect().top + pre.clientHeight - parseFloat(style.paddingBottom);
    var range = document.createRange();
    range.setStart(nodes[0], 0);
    function endAt(offset) {
      var point = pointAt(offset);
      range.setEnd(point.node, point.offset);
      return range.getBoundingClientRect().bottom;
    }
    var low = 0, high = text.length;
    while (low + 1 < high) {
      var mid = Math.floor((low + high) / 2);
      if (endAt(mid) <= bottom) low = mid;
      else high = mid;
    }
    var opening = text.slice(0, low + 1);
    var paragraph = /\r?\n[^\S\r\n]*\r?\n/g, match, at = 0;
    while ((match = paragraph.exec(opening))) at = match.index;
    if (!at || endAt(at) < bottom - pre.clientHeight / 3) {
      var whitespace = /\s+\S/g;
      while ((match = whitespace.exec(opening))) at = match.index;
    }
    if (!at) return null;
    var point = pointAt(at), part = point.node;
    // Auto-linking can produce several inline nodes. Keep an inline element intact at the break.
    while (part.parentNode !== pre) part = part.parentNode;
    if (part === point.node) return point.offset === part.length ? part.nextSibling : part.splitText(point.offset);
    range.selectNodeContents(part);
    range.setStart(point.node, point.offset);
    if (range.collapsed || !range.toString()) return part.nextSibling;
    return part.previousSibling ? part : null;
  }
  function layoutFeedback() {
    document.querySelectorAll("[data-inf-call-feedback] pre[data-inf-call-body]").forEach(function (pre) {
      var group = pre.closest(feedbackTextSelector);
      var strip = group ? group.parentElement : pre.parentElement;
      if (!strip.hasAttribute("data-inf-call-feedback")) return;
      var read = strip.getAttribute("data-inf-feedback-read");
      var less = strip.getAttribute("data-inf-feedback-less");
      var note = strip.getAttribute("data-inf-feedback-note");
      if (!read || !less || !note || !pre.clientWidth) return;
      var fold = group && pre.nextElementSibling;
      var style = getComputedStyle(pre);
      var layout = pre.clientWidth + ":" + style.font + ":" + style.lineHeight;
      var previous = feedbackLayouts.get(pre);
      if (previous && previous.layout === layout && previous.text === pre.textContent) return;
      // Active Find and keyboard selection hold DOM boundaries that a re-split would move.
      if (finding.nodes.length || visual.on || (group || pre).contains(document.activeElement) || (fold && fold.open)) return;
      var selection = document.getSelection();
      if (selection && !selection.isCollapsed && selection.containsNode(group || pre, true)) return;
      if (fold) {
        pre.append(...fold.firstElementChild.childNodes);
        pre.normalize();
        fold.remove();
      }
      pre.removeAttribute("data-inf-feedback-whole");
      if (pre.scrollHeight > pre.clientHeight) {
        var first = feedbackBreak(pre, style);
        if (first) {
          if (!group) {
            group = document.createElement("div");
            group.setAttribute("data-inf-feedback-text", "");
            if (pre.hasAttribute("data-inf-target")) {
              group.setAttribute("data-inf-target", pre.getAttribute("data-inf-target"));
              pre.removeAttribute("data-inf-target");
            }
            pre.before(group);
            group.append(pre);
          }
          if (!fold) {
            fold = document.createElement("details");
            fold.setAttribute("data-inf-feedback-fold", "");
            var summary = document.createElement("summary");
            [read, less, note].forEach(function (words) {
              var label = document.createElement("span");
              label.textContent = words;
              summary.append(label);
            });
            function labelFold() { summary.setAttribute("aria-label", (fold.open ? less : read) + ". " + note); }
            labelFold();
            fold.addEventListener("toggle", labelFold);
            // The native summary slot draws first; keeping its words after the draft in the DOM
            // makes the control searchable without inserting its label into a selected draft range.
            fold.append(document.createElement("pre"), summary);
          }
          var rest = fold.firstElementChild;
          while (first) {
            var next = first.nextSibling;
            rest.append(first);
            first = next;
          }
          pre.after(fold);
        } else {
          pre.setAttribute("data-inf-feedback-whole", "");
        }
      }
      feedbackLayouts.set(pre, { layout: layout, text: pre.textContent });
      if (group && (annotation.current || annotation.queued.length)) paintAnnotations();
    });
  }
`;
