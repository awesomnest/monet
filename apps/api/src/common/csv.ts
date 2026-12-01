export function csvCell(value: string) {
  // Quoting handles delimiters and line breaks. A leading apostrophe keeps spreadsheet
  // applications from interpreting a field as a formula, including after whitespace.
  const text = /^(?:\s*[=+@-]|[\t\r\n])/.test(value) ? `'${value}` : value;
  return `"${text.replaceAll('"', '""')}"`;
}
