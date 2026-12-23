/**
 * The pinned ISO 4217 table (spec 7.7): list one as SIX Group published it for the ISO 4217
 * maintenance agency on 2026-09-17, every code that has a numeric minor unit, grouped by that unit.
 * Codes the list gives no minor unit (the metals, XDR, XSU, XUA, XTS, XXX and the bond accounting
 * units) are not amounts here. A newer list is a pull request that updates this table,
 * CURRENCY_LIST_DATE and the counts in the currency test.
 */
const CODES_BY_EXPONENT: ReadonlyArray<readonly [number, readonly string[]]> = [
  [0, ['BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF']],
  [
    2,
    [
      'AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BMD BND BOB BOV BRL BSD BTN BWP',
      'BYN BZD CAD CDF CHE CHF CHW CNY COP COU CRC CUP CVE CZK DKK DOP DZD EGP ERN ETB',
      'EUR FJD FKP GBP GEL GHS GIP GMD GTQ GYD HKD HNL HTG HUF IDR ILS INR IRR JMD KES',
      'KGS KHR KPW KYD KZT LAK LBP LKR LRD LSL MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR',
      'MWK MXN MXV MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PKR PLN QAR RON RSD',
      'RUB SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TOP',
      'TRY TTD TWD TZS UAH USD USN UYU UZS VED VES WST XAD XCD XCG YER ZAR ZMW ZWG',
    ],
  ],
  [3, ['BHD IQD JOD KWD LYD OMR TND']],
  [4, ['CLF UYW']],
];

/** The publication date of the ISO 4217 list the table copies. */
export const CURRENCY_LIST_DATE = '2026-09-17';

/** Each ISO 4217 code's exponent: the number of decimal places of its minor unit. */
export const CURRENCY_EXPONENTS: ReadonlyMap<string, number> = new Map(
  CODES_BY_EXPONENT.flatMap(([exp, rows]) =>
    rows.flatMap((row) => row.split(' ').map((code) => [code, exp] as const)),
  ),
);

/** Returns a currency's exponent, or null for a code the table does not hold. */
export function currencyExponent(code: string): number | null {
  return CURRENCY_EXPONENTS.get(code) ?? null;
}
