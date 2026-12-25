import UIKit
import WebKit
import Capacitor

/// Registers the app-local plugins (no npm package, no CAP_PLUGIN macro).
class NoetBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(NoetNativePlugin())
        bridge?.registerPluginInstance(NoetTransferPlugin())
        bridge?.registerPluginInstance(NoetSpeechPlugin())
        if let wv = webView { NoetContentViewPatch.apply(to: wv) }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        // idempotent; covers a content view WebKit created after capacitorDidLoad
        if let wv = webView { NoetContentViewPatch.apply(to: wv) }
    }
}

/// Two behaviours of WKWebView's content view (WKContentView) that noet changes, by
/// swapping its class for a runtime subclass (the approach @capacitor/keyboard uses for
/// the accessory bar, without that plugin's resize side effects):
///  1. inputAccessoryView = nil: no grey ▲ ▼ ✓ form bar above the keyboard. noet's own
///     formatting toolbar docks at the keyboard's top edge instead (noet-compact.js
///     follows visualViewport, which shrinks by the keyboard's real height).
///  2. Paste of files: WebKit neither offers Paste for, nor delivers, pasteboard items it
///     cannot map to web types (Files-app PDFs, HEIC photos). canPerformAction enables
///     Paste when the pasteboard has file-like items, and paste: hands them to
///     NoetNativePlugin.takePaste (see there). Anything else goes to WebKit unchanged.
enum NoetContentViewPatch {
    static let suffix = "_NoetPatched"

    static func apply(to webView: WKWebView) {
        guard let content = webView.scrollView.subviews.first(where: { NSStringFromClass(type(of: $0)).hasPrefix("WKContent") }) else {
            NSLog("NoetContentViewPatch: no WKContentView yet"); return
        }
        let base: AnyClass = type(of: content)
        let baseName = NSStringFromClass(base)
        if baseName.hasSuffix(suffix) { return }
        let name = baseName + suffix
        var sub: AnyClass? = NSClassFromString(name)
        if sub == nil {
            guard let c = objc_allocateClassPair(base, name, 0) else { return }

            let accSel = #selector(getter: UIResponder.inputAccessoryView)
            if let m = class_getInstanceMethod(base, accSel) {
                let blk: @convention(block) (AnyObject) -> AnyObject? = { _ in nil }
                class_addMethod(c, accSel, imp_implementationWithBlock(blk), method_getTypeEncoding(m))
            }

            let pasteSel = #selector(UIResponderStandardEditActions.paste(_:))
            let canSel = #selector(UIResponder.canPerformAction(_:withSender:))
            if let m = class_getInstanceMethod(base, canSel), let superImp = class_getMethodImplementation(base, canSel) {
                typealias CanFn = @convention(c) (AnyObject, Selector, Selector, AnyObject?) -> Bool
                let orig = unsafeBitCast(superImp, to: CanFn.self)
                let blk: @convention(block) (AnyObject, Selector, AnyObject?) -> Bool = { me, action, sender in
                    if action == pasteSel && NoetNativePlugin.hasFileItems() { return true }
                    return orig(me, canSel, action, sender)
                }
                class_addMethod(c, canSel, imp_implementationWithBlock(blk), method_getTypeEncoding(m))
            }
            if let m = class_getInstanceMethod(base, pasteSel), let superImp = class_getMethodImplementation(base, pasteSel) {
                typealias PasteFn = @convention(c) (AnyObject, Selector, AnyObject?) -> Void
                let orig = unsafeBitCast(superImp, to: PasteFn.self)
                let blk: @convention(block) (AnyObject, AnyObject?) -> Void = { me, sender in
                    if NoetNativePlugin.takePaste() { return }
                    orig(me, pasteSel, sender)
                }
                class_addMethod(c, pasteSel, imp_implementationWithBlock(blk), method_getTypeEncoding(m))
            }
            objc_registerClassPair(c)
            sub = c
        }
        if let s = sub { object_setClass(content, s) }
        // the accessory view is read when the keyboard comes up; refresh if already up
        (content as? UIResponder)?.reloadInputViews()
        NSLog("NoetContentViewPatch applied: %@", name)
    }
}
