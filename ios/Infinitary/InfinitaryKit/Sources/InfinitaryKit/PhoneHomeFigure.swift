import Foundation

/// #1196: whether Home draws the first mate's figure on this device, under Settings → Appearance, saved here and never
/// sent to the computer (docs/ios.md, "Hiding the first mate's figure"). Nothing saved means this device has not chosen
/// yet, so it starts from the computer's own choice, once.
public enum PhoneHomeFigure {
    static let key = "phone-home-figure"

    public static func saved(in defaults: UserDefaults = .standard) -> Bool? {
        defaults.object(forKey: key) as? Bool
    }

    public static func save(_ drawn: Bool, in defaults: UserDefaults = .standard) {
        defaults.set(drawn, forKey: key)
    }

    /// The choice this device keeps once it hears the computer's: its own saved choice stays whatever it hears, and with
    /// none, the one heard becomes this device's own, saved. Nil while neither is known.
    public static func seed(heard: Bool?, in defaults: UserDefaults = .standard) -> Bool? {
        if let own = saved(in: defaults) { return own }
        guard let heard else { return nil }
        save(heard, in: defaults)
        return heard
    }

    /// Whether the figure is drawn: this device's choice, else the computer's as heard, else drawn.
    public static func drawn(saved: Bool?, heard: Bool?) -> Bool { saved ?? heard ?? true }
}
