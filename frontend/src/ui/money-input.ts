// The form submits BRL text, while the ledger stores integer cents.
export function displayCents(cents: number) {
  if (!cents) return '0,00';
  const digits = String(cents).padStart(4, '0');
  const integer = digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return integer + ',' + digits.slice(-2);
}

export function readCents(text: unknown) {
  const value = String(text).replaceAll('.', '');
  if (!/^\d{1,10},\d{2}$/.test(value)) throw Error('Informe um valor válido.');
  return Number(value.replace(',', ''));
}

export function bindMoneyFields(container: ParentNode) {
  for (const input of container.querySelectorAll<HTMLInputElement>('[data-money]')) {
    let previous = input.value;
    const moveToEnd = () => input.setSelectionRange(input.value.length, input.value.length);
    input.addEventListener('beforeinput', () => {
      if (input.selectionStart === input.selectionEnd) moveToEnd();
    });
    input.addEventListener('input', () => {
      const digits = input.value.replace(/\D/g, '').replace(/^0+/, '');
      if (digits.length <= 12 && /^[\d.,\s]*$/.test(input.value)) {
        previous = displayCents(Number(digits));
      }
      input.value = previous;
      moveToEnd();
    });
    input.addEventListener('paste', event => {
      const text = event.clipboardData?.getData('text');
      if (text == null) return;
      event.preventDefault();
      const value = text.trim().replace(/^R\$\s*/, '');
      if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{2})?$/.test(value)) return;
      const digits = value.replace(/\D/g, '').replace(/^0+/, '');
      if (digits.length > 12) return;
      previous = displayCents(Number(digits));
      input.value = previous;
      moveToEnd();
    });
  }
}
