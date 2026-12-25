import type { OregonRow } from "./oregon";
import type { LicenseRow } from "./texas";
import type { WashingtonRow } from "./washington";

/** One license, in the same shape whichever state published it. */
export interface LicenseRecord {
  id: string;
  /** The business name, or the holder's own name when none was filed. */
  name: string | null;
  /** The person who holds or runs the license, when one is named. */
  holder: string | null;
  /** County or city, uppercase; null when it is outside the market's state. */
  area: string | null;
  /** The firm trades under a person's own name. */
  sole: boolean;
  class: string | null;
  expires: string | null;
  since: string | null;
  state: string;
  city: string | null;
  address: string | null;
  zip: string | null;
  phone: string | null;
  entity: string | null;
  raw: LicenseRow | WashingtonRow | OregonRow;
}
