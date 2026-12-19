/** A disclosure in the sandbox, with no link back to the kept write. */
export const FRAME_FEEDBACK_SCRIPT = String.raw`
  var feedbackLayouts = new WeakMap();
  function feedbackBreak(pre, text, style) {
    var bottom = pre.getBoundingClientRect().top + pre.clientHeight - parseFloat(style.paddingBottom);
    var range = document.createRange();
    range.setStart(text, 0);
    function endAt(offset) {
      range.setEnd(text, offset);
      return range.getBoundingClientRect().bottom;
    }
    var low = 0, high = text.length;
    while (low + 1 < high) {
      var mid = Math.floor((low + high) / 2);
      if (endAt(mid) <= bottom) low = mid;
      else high = mid;
    }
    var words = text.data;
    var opening = words.slice(0, low + 1);
    var paragraph = /\r?\n[^\S\r\n]*\r?\n/g, match, at = 0;
    while ((match = paragraph.exec(opening))) at = match.index;
    if (at && endAt(at) >= bottom - pre.clientHeight / 3) return at;
    var whitespace = /\s+\S/g;
    while ((match = whitespace.exec(opening))) at = match.index;
    return at;
  }
  function layoutFeedback() {
    document.querySelectorAll("[data-inf-call-feedback] > pre[data-inf-call-body]").forEach(function (pre) {
      var strip = pre.parentElement;
      var read = strip.getAttribute("data-inf-feedback-read");
      var less = strip.getAttribute("data-inf-feedback-less");
      var note = strip.getAttribute("data-inf-feedback-note");
      if (!read || !less || !note || !pre.clientWidth || pre.childNodes.length !== 1 || pre.firstChild.nodeType !== 3) return;
      var fold = pre.nextElementSibling;
      if (!fold || !fold.hasAttribute("data-inf-feedback-fold")) fold = null;
      var style = getComputedStyle(pre);
      var layout = pre.clientWidth + ":" + style.font + ":" + style.lineHeight;
      var previous = feedbackLayouts.get(pre);
      if (previous && previous.layout === layout && previous.text === pre.firstChild.data) return;
      if (fold && (fold.open || fold.contains(document.activeElement))) return;
      var selection = document.getSelection();
      if (selection && !selection.isCollapsed && (selection.containsNode(pre, true) || (fold && selection.containsNode(fold, true)))) return;
      // Measure the original preview at its current width; the resize can reuse the fold if it is still needed.
      if (fold) {
        pre.firstChild.appendData(fold.lastElementChild.textContent);
        fold.remove();
      }
      pre.removeAttribute("data-inf-feedback-whole");
      var text = pre.firstChild;
      if (pre.scrollHeight > pre.clientHeight) {
        var at = feedbackBreak(pre, text, style);
        if (at > 0) {
          if (!fold) {
            fold = document.createElement("details");
            fold.setAttribute("data-inf-feedback-fold", "");
            var summary = document.createElement("summary");
            [read, less, note].forEach(function (words) {
              var label = document.createElement("span");
              label.textContent = words;
              summary.append(label);
            });
            fold.append(summary, document.createElement("pre"));
          }
          fold.lastElementChild.replaceChildren(text.splitText(at));
          pre.after(fold);
        } else {
          pre.setAttribute("data-inf-feedback-whole", "");
        }
      }
      feedbackLayouts.set(pre, { layout: layout, text: text.data });
    });
  }
`;
