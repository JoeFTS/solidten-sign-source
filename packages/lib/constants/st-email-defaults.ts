// Solid Ten Sign: the only module that reads the two email-default switches. Read on every call
// (not at import) so tests can flip them. `extractDerivedDocumentMeta` also runs in the browser
// (embed authoring), where `process` does not exist: there the switches read as off.

const readSwitch = (name: 'NEXT_PRIVATE_ST_REPLY_TO_SENDER' | 'NEXT_PRIVATE_ST_EMAIL_SUBJECT_WITH_TITLE') =>
  typeof process !== 'undefined' && process.env?.[name] === 'true';

export const isStReplyToSenderEnabled = () => readSwitch('NEXT_PRIVATE_ST_REPLY_TO_SENDER');

export const isStSubjectWithTitleEnabled = () => readSwitch('NEXT_PRIVATE_ST_EMAIL_SUBJECT_WITH_TITLE');
