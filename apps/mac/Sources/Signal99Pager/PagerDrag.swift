import AppKit
import WebKit

/// Observe real pointer input in WebKit's client world, for both the live
/// receiver and the bundled fallback. This channel has no access to page actions.
@MainActor
final class PagerDrag: NSObject, WKScriptMessageHandler {
    static let name = "signal99PagerDrag"
    var move: ((String, NSPoint) -> Void)?

    static let script = WKUserScript(source: """
        (() => {
            const bridge = window.webkit.messageHandlers.signal99PagerDrag;
            const controls = 'button, a, input, select, textarea, label, summary, [role="button"], [contenteditable]';
            let press, suppressClick = false;
            window.addEventListener('pointerdown', (event) => {
                if (!event.isTrusted || event.button !== 0 || event.pointerType !== 'mouse') return;
                suppressClick = false;
                const movable = event.target instanceof Element && !event.target.closest(controls);
                press = { id: event.pointerId, x: event.screenX, y: event.screenY, movable, moved: false };
                if (movable) {
                    event.target.setPointerCapture(event.pointerId);
                    bridge.postMessage({ phase: 'start', x: 0, y: 0 });
                }
            }, true);
            function update(event, end) {
                if (!event.isTrusted || !press || event.pointerId !== press.id) return;
                const x = event.screenX - press.x, y = event.screenY - press.y;
                press.moved ||= Math.hypot(x, y) >= 4;
                if (press.moved) suppressClick = true;
                if (press.movable && (press.moved || end))
                    bridge.postMessage({ phase: end ? 'end' : 'move', x, y });
                if (end) press = undefined;
            }
            window.addEventListener('pointermove', event => update(event, false), true);
            window.addEventListener('pointerup', event => update(event, true), true);
            function cancel(event) {
                if (!event.isTrusted || event.pointerId !== press?.id) return;
                if (press.movable) bridge.postMessage({ phase: 'cancel', x: 0, y: 0 });
                press = undefined;
            }
            window.addEventListener('pointercancel', cancel, true);
            window.addEventListener('lostpointercapture', cancel, true);
            window.addEventListener('click', event => {
                if (!suppressClick || event.detail === 0) return;
                event.preventDefault();
                event.stopImmediatePropagation();
                suppressClick = false;
            }, true);
        })();
        """, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient)

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let payload = message.body as? [String: Any],
              let phase = payload["phase"] as? String,
              let x = payload["x"] as? Double, let y = payload["y"] as? Double,
              x.isFinite, y.isFinite else { return }
        move?(phase, NSPoint(x: x, y: -y))
    }
}
