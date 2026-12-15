import { DateTime } from 'luxon';

import { resolveDocumentTimeZone, resolveRuntimeDisplayTimeZone, toRuntimeTimeZone } from '../utils/time-zone';

export const DEFAULT_DOCUMENT_DATE_FORMAT = 'yyyy-MM-dd hh:mm a';

export const VALID_DATE_FORMAT_VALUES = [
  DEFAULT_DOCUMENT_DATE_FORMAT,
  'yyyy-MM-dd',
  'dd/MM/yyyy',
  'dd-MM-yyyy',
  'MM/dd/yyyy',
  'yy-MM-dd',
  'MMMM dd, yyyy',
  'EEEE, MMMM dd, yyyy',
  'dd/MM/yyyy hh:mm a',
  'dd/MM/yyyy HH:mm',
  'dd-MM-yyyy hh:mm a',
  'dd-MM-yyyy HH:mm',
  'MM/dd/yyyy hh:mm a',
  'MM/dd/yyyy HH:mm',
  'dd.MM.yyyy',
  'dd.MM.yyyy HH:mm',
  'yyyy-MM-dd HH:mm',
  'yy-MM-dd hh:mm a',
  'yy-MM-dd HH:mm',
  'yyyy-MM-dd HH:mm:ss',
  'MMMM dd, yyyy hh:mm a',
  'MMMM dd, yyyy HH:mm',
  'EEEE, MMMM dd, yyyy hh:mm a',
  'EEEE, MMMM dd, yyyy HH:mm',
  "yyyy-MM-dd'T'HH:mm:ss.SSSXXX",
  // Solid Ten Sign: the stamped time names its zone ("2026-12-14 03:51 PM PST").
  'yyyy-MM-dd hh:mm a ZZZZ',
  'MM/dd/yyyy hh:mm a ZZZZ',
] as const;

export type ValidDateFormat = (typeof VALID_DATE_FORMAT_VALUES)[number];

export const DATE_FORMATS = [
  {
    key: 'yyyy-MM-dd_HH:mm_12H',
    label: 'YYYY-MM-DD hh:mm AM/PM',
    value: DEFAULT_DOCUMENT_DATE_FORMAT,
  },
  {
    key: 'yyyy-MM-dd_hh:mm_12H_ZONE',
    label: 'YYYY-MM-DD hh:mm AM/PM + time zone',
    value: 'yyyy-MM-dd hh:mm a ZZZZ',
  },
  {
    key: 'MMDDYYYY_TIME_12H_ZONE',
    label: 'MM/DD/YYYY hh:mm AM/PM + time zone',
    value: 'MM/dd/yyyy hh:mm a ZZZZ',
  },
  {
    key: 'yyyy-MM-dd_HH:mm',
    label: 'YYYY-MM-DD HH:mm',
    value: 'yyyy-MM-dd HH:mm',
  },
  {
    key: 'DDMMYYYY_TIME',
    label: 'DD/MM/YYYY HH:mm',
    value: 'dd/MM/yyyy HH:mm',
  },
  {
    key: 'DDMMYYYY_TIME_12H',
    label: 'DD/MM/YYYY HH:mm AM/PM',
    value: 'dd/MM/yyyy hh:mm a',
  },
  {
    key: 'DDMMYYYY_DASH_TIME',
    label: 'DD-MM-YYYY HH:mm',
    value: 'dd-MM-yyyy HH:mm',
  },
  {
    key: 'DDMMYYYY_DASH_TIME_12H',
    label: 'DD-MM-YYYY HH:mm AM/PM',
    value: 'dd-MM-yyyy hh:mm a',
  },
  {
    key: 'MMDDYYYY_TIME',
    label: 'MM/DD/YYYY HH:mm',
    value: 'MM/dd/yyyy HH:mm',
  },
  {
    key: 'MMDDYYYY_TIME_12H',
    label: 'MM/DD/YYYY HH:mm AM/PM',
    value: 'MM/dd/yyyy hh:mm a',
  },
  {
    key: 'DDMMYYYYHHMM',
    label: 'DD.MM.YYYY HH:mm',
    value: 'dd.MM.yyyy HH:mm',
  },
  {
    key: 'YYMMDD_TIME',
    label: 'YY-MM-DD HH:mm',
    value: 'yy-MM-dd HH:mm',
  },
  {
    key: 'YYMMDD_TIME_12H',
    label: 'YY-MM-DD HH:mm AM/PM',
    value: 'yy-MM-dd hh:mm a',
  },
  {
    key: 'YYYY_MM_DD_HH_MM_SS',
    label: 'YYYY-MM-DD HH:mm:ss',
    value: 'yyyy-MM-dd HH:mm:ss',
  },
  {
    key: 'MonthDateYear_TIME',
    label: 'Month Date, Year HH:mm',
    value: 'MMMM dd, yyyy HH:mm',
  },
  {
    key: 'MonthDateYear_TIME_12H',
    label: 'Month Date, Year HH:mm AM/PM',
    value: 'MMMM dd, yyyy hh:mm a',
  },
  {
    key: 'DayMonthYear_TIME',
    label: 'Day, Month Year HH:mm',
    value: 'EEEE, MMMM dd, yyyy HH:mm',
  },
  {
    key: 'DayMonthYear_TIME_12H',
    label: 'Day, Month Year HH:mm AM/PM',
    value: 'EEEE, MMMM dd, yyyy hh:mm a',
  },
  {
    key: 'ISO8601',
    label: 'ISO 8601',
    value: "yyyy-MM-dd'T'HH:mm:ss.SSSXXX",
  },
  {
    key: 'YYYYMMDD',
    label: 'YYYY-MM-DD',
    value: 'yyyy-MM-dd',
  },
  {
    key: 'DDMMYYYY',
    label: 'DD/MM/YYYY',
    value: 'dd/MM/yyyy',
  },
  {
    key: 'DDMMYYYY_DASH',
    label: 'DD-MM-YYYY',
    value: 'dd-MM-yyyy',
  },
  {
    key: 'MMDDYYYY',
    label: 'MM/DD/YYYY',
    value: 'MM/dd/yyyy',
  },
  {
    key: 'DDMMYYYY_DOT',
    label: 'DD.MM.YYYY',
    value: 'dd.MM.yyyy',
  },
  {
    key: 'YYMMDD',
    label: 'YY-MM-DD',
    value: 'yy-MM-dd',
  },
  {
    key: 'MonthDateYear',
    label: 'Month Date, Year',
    value: 'MMMM dd, yyyy',
  },
  {
    key: 'DayMonthYear',
    label: 'Day, Month Year',
    value: 'EEEE, MMMM dd, yyyy',
  },
] satisfies {
  key: string;
  label: string;
  value: (typeof VALID_DATE_FORMAT_VALUES)[number];
}[];

/**
 * Solid Ten Sign: whether a luxon format prints a time zone (`z`, `ZZZZ`, ...). Quoted literal text
 * (`'T'`) is ignored.
 */
export const dateFormatHasZone = (dateFormat: string): boolean => /[zZ]/.test(dateFormat.replace(/'[^']*'/g, ''));

type FormatDateFieldStampOptions = {
  timezone: string | null | undefined;
  dateFormat: string | null | undefined;
  /** The instant to stamp. Defaults to now. */
  now?: DateTime;
};

/**
 * Solid Ten Sign: the text a date field gets when it is signed. Every place that stamps a date
 * field uses this, so a stored zone that is not valid falls back to UTC instead of printing
 * "Invalid DateTime" into the document. The zone comes from the bundled table; on the server the
 * canonical name is used as it is (a unit test proves Node knows every table zone). A browser
 * preview with older zone data uses an old name of the same zone, else UTC; the server stamps again.
 */
export const formatDateFieldStamp = ({ timezone, dateFormat, now = DateTime.now() }: FormatDateFieldStampOptions) =>
  now.setZone(resolveRuntimeDisplayTimeZone(timezone).runtimeZone).toFormat(dateFormat || DEFAULT_DOCUMENT_DATE_FORMAT);

type ConvertToLocalSystemFormatOptions = {
  customText: string;
  dateFormat: string | null | undefined;
  timezone: string | null | undefined;
};

export const convertToLocalSystemFormat = ({
  customText,
  dateFormat,
  timezone,
}: ConvertToLocalSystemFormatOptions): string => {
  const coalescedDateFormat = dateFormat ?? DEFAULT_DOCUMENT_DATE_FORMAT;
  // Solid Ten Sign: a value that names its own zone ("... PM PST") needs no conversion, and luxon
  // cannot parse zone names back (`ZZZZ`), so it is shown exactly as stamped.
  if (dateFormatHasZone(coalescedDateFormat)) {
    return customText;
  }

  // Solid Ten Sign: the same zone the stamp was written in (UTC when the stored zone is not valid),
  // as a name this runtime can compute with. A browser whose zone data does not know the zone at
  // all cannot convert the stamp, so it shows the stamp exactly as written (never shifted).
  const coalescedTimezone = toRuntimeTimeZone(resolveDocumentTimeZone(timezone));

  if (coalescedTimezone === null) {
    return customText;
  }

  const parsedDate = DateTime.fromFormat(customText, coalescedDateFormat, {
    zone: coalescedTimezone,
  });

  if (!parsedDate.isValid) {
    return 'Invalid date';
  }

  const hasHour = DateTime.fromFormatExplain(customText, coalescedDateFormat).tokens.some(
    ({ literal, val }) => !literal && ['h', 'hh', 'H', 'HH'].includes(val),
  );

  // Formats without an hour are calendar dates, not moments, so converting them to the viewer's timezone could
  // only shift the day.
  if (!hasHour) {
    return parsedDate.toFormat(coalescedDateFormat);
  }

  return parsedDate.toLocal().toFormat(coalescedDateFormat);
};

export const isValidDateFormat = (dateFormat: unknown): dateFormat is ValidDateFormat => {
  return VALID_DATE_FORMAT_VALUES.includes(dateFormat as ValidDateFormat);
};
