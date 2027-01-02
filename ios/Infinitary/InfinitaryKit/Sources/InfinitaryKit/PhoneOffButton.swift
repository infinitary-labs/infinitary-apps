/// Why a plan card's button, or the arrow beside it, does nothing now, as the computer marked it (`cardActionSchema`,
/// src/shared/cards.ts). A reason this phone does not know reads as none, so the button draws as usual.
public enum PhoneOffButton {
    /// Why the whole button is off.
    public static func words(_ action: PhoneJSON) -> String? {
        action["off"].text == "critique-running" ? PhoneMessages.cardCritiqueOffRunning() : nil
    }

    /// Why only its arrow is off, while the button itself still presses.
    public static func menuWords(_ action: PhoneJSON) -> String? {
        action["menuOff"].text == "no-crewmate" ? PhoneMessages.buildMenuOffNoCrewmate() : nil
    }
}
