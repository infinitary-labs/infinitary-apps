import { currentLanguage } from "./i18n/current";
import { isPseudoLanguage, SOURCE_LANGUAGE } from "./i18n/languages";

/**
 * Pages of the project's website that the desktop app and the phone both open. The privacy policy is English only:
 * the site serves no translated copy, so a language's own address would not answer.
 */
export const PRIVACY_POLICY_PAGE = "https://getinfinitary.com/privacy/";
/** Where a person gets Infinitary for their computer, which the phone's first screen names. */
export const DOWNLOADS_PAGE = "https://getinfinitary.com/downloads/";

export function kiroGatewaySetupPage(): string {
  const language = currentLanguage();
  const prefix =
    language === SOURCE_LANGUAGE || isPseudoLanguage(language) ? "" : `${language.toLowerCase()}/`;
  return `https://docs.getinfinitary.com/${prefix}subscriptions-and-quota/#kiro-gateway`;
}
