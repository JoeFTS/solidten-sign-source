import { describe, expect, it } from 'vitest';
import { ZStEmailMessageSchema, ZStEmailSubjectSchema } from '../types/st-email-defaults';
import { generateDefaultOrganisationSettings } from './organisations';
import { renderCustomEmailTemplate } from './render-custom-email-template';
import {
  resolveStEmailMessageTemplate,
  resolveStEmailSubject,
  type StEmailTemplateVariables,
} from './st-email-template';
import { extractDerivedTeamSettings, generateDefaultTeamSettings } from './teams';

const SAMPLE_SUBJECT = 'Signature requested: {document.name}';
const SAMPLE_MESSAGE =
  'Hello {signer.name},\n\n{sender.name} at {team.name} sent you "{document.name}" to review and sign. Use the button in this email to open it.\n\nIf you have a question, reply to this email.';

const variables: StEmailTemplateVariables = {
  'signer.name': 'Amit Signer',
  'signer.email': 'amit.signer@example.com',
  'document.name': 'Master Services Agreement - Newport Consulting',
  'sender.name': 'Carl Sample',
  'sender.email': 'carl.sample@example.com',
  'team.name': 'Solid Ten',
};

describe('Solid Ten Sign: subject and message order', () => {
  it('the document subject wins over the standard, the standard over the built-in', () => {
    const builtInSubject = 'Please sign: Master Services Agreement - Newport Consulting';

    expect(
      resolveStEmailSubject({
        documentSubject: 'Own {signer.name}',
        standardSubject: SAMPLE_SUBJECT,
        builtInSubject,
        variables,
      }),
    ).toBe('Own Amit Signer');
    expect(
      resolveStEmailSubject({ documentSubject: null, standardSubject: SAMPLE_SUBJECT, builtInSubject, variables }),
    ).toBe('Signature requested: Master Services Agreement - Newport Consulting');
    expect(resolveStEmailSubject({ documentSubject: '', standardSubject: null, builtInSubject, variables })).toBe(
      builtInSubject,
    );
  });

  it('a reminder wraps the document or standard subject, not the built-in one', () => {
    const wrap = (subject: string) => `Reminder: ${subject}`;

    expect(
      resolveStEmailSubject({
        documentSubject: null,
        standardSubject: SAMPLE_SUBJECT,
        builtInSubject: 'B',
        variables,
        wrap,
      }),
    ).toBe('Reminder: Signature requested: Master Services Agreement - Newport Consulting');
    expect(
      resolveStEmailSubject({ documentSubject: null, standardSubject: null, builtInSubject: 'B', variables, wrap }),
    ).toBe('B');
  });

  it('the message is the document one, else the standard, else empty (the built-in text then applies)', () => {
    expect(resolveStEmailMessageTemplate({ documentMessage: 'Own', standardMessage: SAMPLE_MESSAGE })).toBe('Own');
    expect(resolveStEmailMessageTemplate({ documentMessage: '', standardMessage: SAMPLE_MESSAGE })).toBe(
      SAMPLE_MESSAGE,
    );
    expect(resolveStEmailMessageTemplate({ documentMessage: null, standardMessage: null })).toBe('');
  });

  it('renders the sample message with every placeholder', () => {
    expect(renderCustomEmailTemplate(SAMPLE_MESSAGE, variables)).toBe(
      'Hello Amit Signer,\n\nCarl Sample at Solid Ten sent you "Master Services Agreement - Newport Consulting" to review and sign. Use the button in this email to open it.\n\nIf you have a question, reply to this email.',
    );
  });
});

describe('Solid Ten Sign: hostile values in placeholders', () => {
  const hostile: StEmailTemplateVariables = {
    'signer.name': 'Eve\r\nBcc: victim@example.com',
    'signer.email': 'eve@example.com',
    'document.name': '<img src=x onerror=alert(1)> {signer.email}\nX-Injected: 1',
    'sender.name': '{team.name}',
    'sender.email': 'carl.sample@example.com',
    'team.name': '</p><script>x</script>',
  };

  it('a subject never holds a line break, so no value can start a second header', () => {
    const subject = resolveStEmailSubject({
      documentSubject: null,
      standardSubject: '{signer.name} / {document.name}',
      builtInSubject: 'x',
      variables: hostile,
    });

    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject).toBe('Eve Bcc: victim@example.com / <img src=x onerror=alert(1)> {signer.email} X-Injected: 1');
  });

  it('a built-in subject that holds the title is not scanned for placeholders', () => {
    expect(
      resolveStEmailSubject({
        documentSubject: null,
        standardSubject: null,
        builtInSubject: 'Please sign: {signer.email}',
        variables: hostile,
      }),
    ).toBe('Please sign: {signer.email}');
  });

  it('values are inserted once: a value holding a placeholder stays literal text', () => {
    expect(renderCustomEmailTemplate('{sender.name}|{document.name}', hostile)).toBe(
      '{team.name}|<img src=x onerror=alert(1)> {signer.email}\nX-Injected: 1',
    );
  });

  it('an unknown placeholder keeps the upstream behaviour (braces dropped, word kept)', () => {
    expect(renderCustomEmailTemplate('Hi {unknown.thing}', variables)).toBe('Hi unknown.thing');
    expect(renderCustomEmailTemplate('{constructor} {__proto__} {toString}', variables)).toBe(
      'constructor __proto__ toString',
    );
  });
});

describe('Solid Ten Sign: standard subject and message settings', () => {
  it('a team value null inherits the organisation value; a team value overrides it', () => {
    const organisation = {
      ...generateDefaultOrganisationSettings(),
      stEmailSubject: 'Org subject',
      stEmailMessage: 'Org message',
    };

    const inheriting = extractDerivedTeamSettings(organisation, generateDefaultTeamSettings());

    expect(inheriting.stEmailSubject).toBe('Org subject');
    expect(inheriting.stEmailMessage).toBe('Org message');

    const overriding = extractDerivedTeamSettings(organisation, {
      ...generateDefaultTeamSettings(),
      stEmailSubject: 'Team subject',
    });

    expect(overriding.stEmailSubject).toBe('Team subject');
    expect(overriding.stEmailMessage).toBe('Org message');
  });

  it('the subject must be one line and at most 255 characters; blank is stored as null', () => {
    expect(ZStEmailSubjectSchema.safeParse('Line one\nBcc: x@example.com').success).toBe(false);
    expect(ZStEmailSubjectSchema.safeParse('Line one\rX').success).toBe(false);
    expect(ZStEmailSubjectSchema.safeParse('a'.repeat(256)).success).toBe(false);
    expect(ZStEmailSubjectSchema.parse('a'.repeat(255))).toBe('a'.repeat(255));
    expect(ZStEmailSubjectSchema.parse('   ')).toBeNull();
    expect(ZStEmailSubjectSchema.parse(null)).toBeNull();
  });

  it('the message may span lines, at most 5000 characters; blank is stored as null', () => {
    expect(ZStEmailMessageSchema.parse(SAMPLE_MESSAGE)).toBe(SAMPLE_MESSAGE);
    expect(ZStEmailMessageSchema.safeParse('a'.repeat(5001)).success).toBe(false);
    expect(ZStEmailMessageSchema.parse(' \n ')).toBeNull();
  });
});
