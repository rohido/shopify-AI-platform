import { describe, expect, it } from 'vitest';
import { type Attempt, judgeAttempt } from '../src/forms.js';

const nothing: Attempt = {
  native: [],
  messages: [],
  success: false,
  challenge: false,
  captcha: false,
  refused: false,
};

describe('form verdicts (P9-05)', () => {
  it('passes when the browser or the store tells the shopper', () => {
    const native = {
      ...nothing,
      native: [{ email: true, message: 'Please fill out this field.' }],
    };
    expect(judgeAttempt(native, 'empty')).toMatchObject({
      status: 'PASSED',
      actual: 'The browser stops it: “Please fill out this field.”',
    });
    const shown = { ...nothing, messages: ['Email can’t be blank.'] };
    expect(judgeAttempt(shown, 'empty')).toMatchObject({
      status: 'PASSED',
      actual: 'Message shown: “Email can’t be blank.”',
      details: ['Email can’t be blank.'],
    });
  });

  it('judges the invalid email by the email field, not another one', () => {
    const name = { ...nothing, native: [{ email: false, message: 'Please fill out this field.' }] };
    // For a required-field check any required field counts…
    expect(judgeAttempt(name, 'empty').status).toBe('PASSED');
    // …but another field stopping the form says nothing about the email.
    expect(judgeAttempt(name, 'invalid')).toMatchObject({
      status: 'SKIPPED',
      actual: 'Another field stopped the form first: “Please fill out this field.”',
    });
  });

  it('fails a form that claims success or says nothing', () => {
    expect(judgeAttempt({ ...nothing, success: true }, 'invalid')).toMatchObject({
      status: 'FAILED',
      failureReason: 'The form accepts an invalid email',
    });
    expect(judgeAttempt(nothing, 'empty')).toMatchObject({
      status: 'FAILED',
      actual: 'No message',
      failureReason: 'Nothing tells the shopper what’s missing',
    });
  });

  it('doesn’t judge what a captcha or the audit itself stopped', () => {
    expect(judgeAttempt({ ...nothing, challenge: true }, 'empty').status).toBe('SKIPPED');
    expect(judgeAttempt({ ...nothing, captcha: true }, 'empty').status).toBe('SKIPPED');
    expect(judgeAttempt({ ...nothing, refused: true }, 'invalid').status).toBe('SKIPPED');
    // A message still counts when the page also loads a captcha.
    expect(
      judgeAttempt({ ...nothing, captcha: true, messages: ['Email is invalid.'] }, 'invalid'),
    ).toMatchObject({ status: 'PASSED' });
  });
});
