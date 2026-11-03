const button = document.getElementById('counter-btn');
const output = document.getElementById('counter');

let count = 0;

button.addEventListener('click', () => {
  count += 1;
  output.textContent = String(count);
});
