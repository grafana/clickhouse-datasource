import { formatVariableValue } from './variableValues';

describe('formatVariableValue', () => {
  it.each([
    { name: 'an apostrophe', value: "O'Brien", expected: "O\\'Brien" },
    { name: 'backslashes', value: 'C:\\temp\\', expected: 'C:\\\\temp\\\\' },
    {
      name: 'a trailing backslash',
      value: 'a value that ends with a backslash\\',
      expected: 'a value that ends with a backslash\\\\',
    },
    { name: 'a plain value', value: 'Smith', expected: 'Smith' },
    { name: 'a percent sign', value: '50%', expected: '50%' },
    { name: 'a number', value: 50, expected: 50 },
  ])('keeps a single value with $name as the same text', ({ value, expected }) => {
    expect(formatVariableValue(value)).toBe(expected);
  });

  it.each([
    { name: 'an apostrophe', value: ["O'Brien", 'Smith'], expected: "'O\\'Brien','Smith'" },
    { name: 'backslashes', value: ['C:\\temp\\', 'Smith'], expected: "'C:\\\\temp\\\\','Smith'" },
    {
      name: 'a trailing backslash',
      value: ['a value that ends with a backslash\\'],
      expected: "'a value that ends with a backslash\\\\'",
    },
    { name: 'plain values', value: ['Smith', '50%'], expected: "'Smith','50%'" },
    { name: 'numbers', value: [1, 2], expected: "'1','2'" },
    { name: 'no values', value: [], expected: "''" },
  ])('quotes each of several values with $name', ({ value, expected }) => {
    expect(formatVariableValue(value)).toBe(expected);
  });
});
