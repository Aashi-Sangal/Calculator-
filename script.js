(() => {
  "use strict";

  const STORAGE_KEY = "codealpha_calculator_history_v1";
  const MAX_HISTORY_ITEMS = 40;
  const BINARY_OPERATORS = new Set(["+", "-", "*", "/"]);

  class DivisionByZeroError extends Error {
    constructor() {
      super("Cannot divide by 0");
      this.name = "DivisionByZeroError";
    }
  }

  // DOM References
  const displayPanel = document.getElementById("display-panel");
  const statusBadge = document.getElementById("status-badge");
  const expressionDisplay = document.getElementById("expression-display");
  const resultDisplay = document.getElementById("result-display");
  const copyBtn = document.getElementById("copy-btn");
  const copyLabel = document.getElementById("copy-label");
  const keypad = document.querySelector(".keypad");

  const historyPanel = document.getElementById("history-panel");
  const historyBackdrop = document.getElementById("history-backdrop");
  const historyToggleBtn = document.getElementById("history-toggle-btn");
  const closeHistoryBtn = document.getElementById("close-history-btn");
  const clearHistoryBtn = document.getElementById("clear-history-btn");
  const historyList = document.getElementById("history-list");
  const historyEmpty = document.getElementById("history-empty");
  const historyCount = document.getElementById("history-count");

  // Application State
  let expression = "0";
  let justEvaluated = false;
  let errorState = false;
  let lastRawResult = "0";
  let copyTimer = null;
  let history = loadHistory();

  /**
   * Tokenize a mathematical expression string into numbers and operators.
   */
  function tokenize(expr) {
    const tokens = [];
    let i = 0;

    while (i < expr.length) {
      const ch = expr[i];

      if (ch === " ") {
        i += 1;
        continue;
      }

      if ((ch >= "0" && ch <= "9") || ch === ".") {
        let numStr = "";
        let dotCount = 0;

        while (i < expr.length && ((expr[i] >= "0" && expr[i] <= "9") || expr[i] === ".")) {
          if (expr[i] === ".") {
            dotCount += 1;
            if (dotCount > 1) {
              throw new Error("Invalid decimal");
            }
          }
          numStr += expr[i];
          i += 1;
        }

        if (numStr === ".") {
          throw new Error("Incomplete number");
        }

        // Support scientific notation (e.g. 1.5e+21, 2e-7) from previous large/small results
        if (i < expr.length && (expr[i] === "e" || expr[i] === "E")) {
          let expPart = expr[i];
          let j = i + 1;
          if (j < expr.length && (expr[j] === "+" || expr[j] === "-")) {
            expPart += expr[j];
            j += 1;
          }
          let expDigits = "";
          while (j < expr.length && expr[j] >= "0" && expr[j] <= "9") {
            expDigits += expr[j];
            j += 1;
          }
          if (expDigits.length === 0) {
            throw new Error("Invalid exponent");
          }
          numStr += expPart + expDigits;
          i = j;
        }

        const parsed = Number(numStr);
        if (!Number.isFinite(parsed)) {
          throw new Error("Number out of range");
        }
        tokens.push({ type: "number", value: parsed });
        continue;
      }

      if (BINARY_OPERATORS.has(ch) || ch === "%") {
        tokens.push({ type: "op", value: ch });
        i += 1;
        continue;
      }

      throw new Error(`Unexpected character: ${ch}`);
    }

    return tokens;
  }

  /**
   * Recursive descent parser respecting operator precedence:
   *   Postfix (%) > Unary (+/-) > Mul/Div (*, /) > Add/Sub (+, -)
   */
  function evaluateExpression(expr) {
    const tokens = tokenize(expr);
    if (tokens.length === 0) {
      throw new Error("Empty expression");
    }

    let pos = 0;

    function peek() {
      return tokens[pos] || null;
    }

    function consume() {
      const token = tokens[pos];
      pos += 1;
      return token;
    }

    function parseAddSub() {
      let left = parseMulDiv();

      while (peek() && peek().type === "op" && (peek().value === "+" || peek().value === "-")) {
        const op = consume().value;
        const right = parseMulDiv();
        left = op === "+" ? left + right : left - right;
      }

      return left;
    }

    function parseMulDiv() {
      let left = parseUnary();

      while (peek() && peek().type === "op" && (peek().value === "*" || peek().value === "/")) {
        const op = consume().value;
        const right = parseUnary();
        if (op === "/") {
          if (right === 0) {
            throw new DivisionByZeroError();
          }
          left = left / right;
        } else {
          left = left * right;
        }
      }

      return left;
    }

    function parseUnary() {
      if (peek() && peek().type === "op" && (peek().value === "+" || peek().value === "-")) {
        const op = consume().value;
        const value = parseUnary();
        return op === "-" ? -value : value;
      }
      return parsePostfix();
    }

    function parsePostfix() {
      let value = parsePrimary();

      while (peek() && peek().type === "op" && peek().value === "%") {
        consume();
        value = value / 100;
      }

      return value;
    }

    function parsePrimary() {
      const token = peek();
      if (!token || token.type !== "number") {
        throw new Error("Expected number");
      }
      consume();
      return token.value;
    }

    const rawResult = parseAddSub();
    if (pos < tokens.length) {
      throw new Error("Unexpected trailing tokens");
    }

    if (!Number.isFinite(rawResult)) {
      throw new Error("Result out of range");
    }

    return normalizeFloat(rawResult);
  }

  /**
   * Eliminate floating-point artifacts like 0.1 + 0.2 = 0.30000000000000004.
   */
  function normalizeFloat(num) {
    if (Object.is(num, -0) || num === 0) {
      return 0;
    }
    return Number(num.toPrecision(12));
  }

  /**
   * Format a numeric result for display (with grouping commas or scientific notation).
   */
  function formatNumberForDisplay(num) {
    if (!Number.isFinite(num)) {
      return "Error";
    }
    if (num === 0) {
      return "0";
    }

    const abs = Math.abs(num);
    if (abs >= 1e12 || abs < 1e-6) {
      return num.toExponential(6).replace(/\.?0+e/, "e");
    }

    const sign = num < 0 ? "-" : "";
    const [intPart, decPart] = String(abs).split(".");
    const formattedInt = Number(intPart).toLocaleString("en-US");
    return decPart !== undefined ? `${sign}${formattedInt}.${decPart}` : `${sign}${formattedInt}`;
  }

  /**
   * Format a numeric result as a clean raw string for clipboard/reuse.
   */
  function formatRawNumber(num) {
    if (!Number.isFinite(num)) {
      return "0";
    }
    if (num === 0) {
      return "0";
    }
    return String(normalizeFloat(num));
  }

  /**
   * Format an expression for display using typographic operators and comma grouping.
   */
  function formatExpressionForDisplay(expr) {
    const tokenPattern = /(\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|[+\-*/%])/g;
    const parts = [];
    let match;

    while ((match = tokenPattern.exec(expr)) !== null) {
      const token = match[0];
      if (token === "*") {
        parts.push(" × ");
      } else if (token === "/") {
        parts.push(" ÷ ");
      } else if (token === "+") {
        parts.push(" + ");
      } else if (token === "-") {
        parts.push(parts.length === 0 ? "-" : " − ");
      } else if (token === "%") {
        parts.push("%");
      } else if (/[eE]/.test(token)) {
        parts.push(token);
      } else {
        const [intPart, decPart] = token.split(".");
        const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
        parts.push(decPart !== undefined ? `${formattedInt}.${decPart}` : formattedInt);
      }
    }

    return parts.join("").replace(/ {2,}/g, " ").trim();
  }

  /**
   * Check whether the expression contains at least one calculation operator.
   */
  function hasCalculationOperator(expr) {
    // Strip scientific notation exponents (e+ / e-) and leading unary minus
    const stripped = expr
      .replace(/[eE][+-]?\d+/g, "")
      .replace(/^-/, "");
    return /[+\-*/%]/.test(stripped);
  }

  /**
   * Get the current trailing numeric segment (since the last operator).
   */
  function getCurrentNumberSegment(expr) {
    const match = expr.match(/(\d*\.?\d*)$/);
    return match ? match[0] : "";
  }

  /**
   * Append a digit ("0"-"9") to the expression.
   */
  function appendDigit(digit) {
    if (errorState || justEvaluated) {
      expression = digit;
      justEvaluated = false;
      errorState = false;
      render();
      return;
    }

    const lastChar = expression.slice(-1);
    if (lastChar === "%") {
      expression += `*${digit}`;
      render();
      return;
    }

    const segment = getCurrentNumberSegment(expression);
    if (segment === "0") {
      expression = expression.slice(0, -1) + digit;
    } else {
      expression += digit;
    }

    render();
  }

  /**
   * Append a decimal point (".") to the expression.
   */
  function appendDecimal() {
    if (errorState || justEvaluated) {
      expression = "0.";
      justEvaluated = false;
      errorState = false;
      render();
      return;
    }

    const lastChar = expression.slice(-1);
    if (lastChar === "%") {
      expression += "*0.";
      render();
      return;
    }

    if (BINARY_OPERATORS.has(lastChar)) {
      expression += "0.";
      render();
      return;
    }

    const segment = getCurrentNumberSegment(expression);
    if (!segment.includes(".")) {
      expression += segment === "" ? "0." : ".";
    }

    render();
  }

  /**
   * Append a binary operator ("+", "-", "*", "/").
   */
  function appendOperator(op) {
    if (errorState) {
      return;
    }

    if (justEvaluated) {
      expression = lastRawResult + op;
      justEvaluated = false;
      render();
      return;
    }

    const lastChar = expression.slice(-1);
    if (BINARY_OPERATORS.has(lastChar)) {
      // Allow unary minus only when expression is just "-"
      if (expression === "-" && op !== "-") {
        return;
      }
      expression = expression.slice(0, -1) + op;
      render();
      return;
    }

    if (lastChar === ".") {
      expression += "0";
    }

    if (expression === "0" && op === "-") {
      expression = "-";
      render();
      return;
    }

    expression += op;
    render();
  }

  /**
   * Append percentage operator ("%").
   */
  function appendPercent() {
    if (errorState) {
      return;
    }

    if (justEvaluated) {
      expression = `${lastRawResult}%`;
      justEvaluated = false;
      render();
      return;
    }

    const lastChar = expression.slice(-1);
    if (BINARY_OPERATORS.has(lastChar) || lastChar === "%") {
      return;
    }

    if (lastChar === ".") {
      expression += "0";
    }

    expression += "%";
    render();
  }

  /**
   * Delete the last character (DEL).
   */
  function handleDelete() {
    if (errorState) {
      errorState = false;
      justEvaluated = false;
      expression = expression.length > 1 ? expression.slice(0, -1) : "0";
      render();
      return;
    }

    if (justEvaluated) {
      justEvaluated = false;
      if (/[eE]/.test(lastRawResult)) {
        expression = "0";
      } else {
        expression = lastRawResult.length > 1 ? lastRawResult.slice(0, -1) : "0";
        if (expression === "-") {
          expression = "0";
        }
      }
      render();
      return;
    }

    if (expression.length <= 1) {
      expression = "0";
    } else {
      expression = expression.slice(0, -1);
    }

    render();
  }

  /**
   * Clear everything (AC).
   */
  function handleClear() {
    expression = "0";
    justEvaluated = false;
    errorState = false;
    lastRawResult = "0";
    render();
  }

  /**
   * Evaluate the current expression when "=" is pressed.
   */
  function handleEquals() {
    if (errorState) {
      return;
    }

    const lastChar = expression.slice(-1);
    if (BINARY_OPERATORS.has(lastChar)) {
      return;
    }

    if (justEvaluated) {
      return;
    }

    try {
      const result = evaluateExpression(expression);
      const raw = formatRawNumber(result);
      const displayExpr = formatExpressionForDisplay(expression);
      const displayRes = formatNumberForDisplay(result);

      if (hasCalculationOperator(expression)) {
        addHistoryEntry({
          expression,
          displayExpression: displayExpr,
          rawResult: raw,
          displayResult: displayRes,
        });
      }

      lastRawResult = raw;
      justEvaluated = true;
      errorState = false;
      render(displayExpr, displayRes);
    } catch (err) {
      if (err instanceof DivisionByZeroError) {
        triggerError("Cannot divide by 0");
      } else {
        triggerError("Invalid expression");
      }
    }
  }

  /**
   * Display an error state and shake animation.
   */
  function triggerError(message) {
    errorState = true;
    justEvaluated = false;

    displayPanel.classList.remove("has-error");
    // Force reflow so repeat errors re-trigger the shake animation
    void displayPanel.offsetWidth;
    displayPanel.classList.add("has-error");

    statusBadge.textContent = "Error";
    statusBadge.className = "mode-badge is-error";

    expressionDisplay.textContent = formatExpressionForDisplay(expression);
    expressionDisplay.classList.remove("is-evaluated");

    resultDisplay.textContent = message;
    resultDisplay.className = "result-display is-error";
    copyBtn.disabled = true;
  }

  /**
   * Render display, live calculation preview, and toolbar states.
   */
  function render(finalDisplayExpr = null, finalDisplayRes = null) {
    displayPanel.classList.remove("has-error");

    if (justEvaluated && finalDisplayRes !== null) {
      statusBadge.textContent = "Result";
      statusBadge.className = "mode-badge is-live";

      expressionDisplay.textContent = `${finalDisplayExpr} =`;
      expressionDisplay.classList.remove("is-compact");
      expressionDisplay.classList.add("is-evaluated");

      resultDisplay.textContent = finalDisplayRes;
      resultDisplay.className = "result-display is-final";
      copyBtn.disabled = false;
      return;
    }

    const formattedExpr = formatExpressionForDisplay(expression);
    expressionDisplay.textContent = formattedExpr;
    expressionDisplay.classList.remove("is-evaluated");
    expressionDisplay.classList.toggle("is-compact", formattedExpr.length > 14);
    expressionDisplay.scrollLeft = expressionDisplay.scrollWidth;

    const lastChar = expression.slice(-1);
    const canPreview =
      hasCalculationOperator(expression) &&
      !BINARY_OPERATORS.has(lastChar) &&
      expression !== "-";

    if (!canPreview) {
      statusBadge.textContent = "Ready";
      statusBadge.className = "mode-badge";
      resultDisplay.textContent = "";
      resultDisplay.className = "result-display is-preview";

      try {
        const val = evaluateExpression(expression);
        lastRawResult = formatRawNumber(val);
        copyBtn.disabled = false;
      } catch {
        copyBtn.disabled = true;
      }
      return;
    }

    try {
      const liveValue = evaluateExpression(expression);
      lastRawResult = formatRawNumber(liveValue);
      statusBadge.textContent = "Live";
      statusBadge.className = "mode-badge is-live";
      resultDisplay.textContent = `= ${formatNumberForDisplay(liveValue)}`;
      resultDisplay.className = "result-display is-preview";
      copyBtn.disabled = false;
    } catch (err) {
      if (err instanceof DivisionByZeroError) {
        statusBadge.textContent = "Warning";
        statusBadge.className = "mode-badge is-error";
        resultDisplay.textContent = "Cannot divide by 0";
        resultDisplay.className = "result-display is-error";
        copyBtn.disabled = true;
      } else {
        statusBadge.textContent = "Ready";
        statusBadge.className = "mode-badge";
        resultDisplay.textContent = "";
        resultDisplay.className = "result-display is-preview";
        copyBtn.disabled = true;
      }
    }
  }

  /**
   * Copy the current result to clipboard with visual feedback.
   */
  async function copyResultToClipboard() {
    if (errorState || copyBtn.disabled) {
      return;
    }

    const textToCopy = lastRawResult;
    let copied = false;

    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(textToCopy);
        copied = true;
      } catch {
        copied = false;
      }
    }

    if (!copied) {
      const helper = document.createElement("textarea");
      helper.value = textToCopy;
      helper.setAttribute("readonly", "");
      helper.style.position = "fixed";
      helper.style.opacity = "0";
      document.body.appendChild(helper);
      helper.select();
      try {
        copied = document.execCommand("copy");
      } catch {
        copied = false;
      }
      document.body.removeChild(helper);
    }

    if (copied) {
      copyBtn.classList.add("is-copied");
      copyLabel.textContent = "Copied!";
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copyBtn.classList.remove("is-copied");
        copyLabel.textContent = "Copy";
      }, 1700);
    }
  }

  /**
   * History Persistence & Rendering
   */
  function loadHistory() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (!saved) {
        return [];
      }
      const parsed = JSON.parse(saved);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveHistory() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(history));
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }

  function addHistoryEntry(entry) {
    history.unshift(entry);
    if (history.length > MAX_HISTORY_ITEMS) {
      history = history.slice(0, MAX_HISTORY_ITEMS);
    }
    saveHistory();
    renderHistory();
  }

  function clearHistory() {
    history = [];
    saveHistory();
    renderHistory();
  }

  function renderHistory() {
    historyCount.textContent = String(history.length);
    clearHistoryBtn.disabled = history.length === 0;

    if (history.length === 0) {
      historyEmpty.classList.remove("is-hidden");
      historyList.classList.add("is-hidden");
      historyList.innerHTML = "";
      return;
    }

    historyEmpty.classList.add("is-hidden");
    historyList.classList.remove("is-hidden");
    historyList.innerHTML = "";

    const fragment = document.createDocumentFragment();
    history.forEach((item) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "history-item";
      btn.title = "Click to reuse this calculation";

      const exprSpan = document.createElement("span");
      exprSpan.className = "history-expr";
      exprSpan.textContent = `${item.displayExpression} =`;

      const resSpan = document.createElement("span");
      resSpan.className = "history-res";
      resSpan.textContent = item.displayResult;

      btn.appendChild(exprSpan);
      btn.appendChild(resSpan);

      btn.addEventListener("click", () => {
        reuseHistoryItem(item);
        closeMobileHistory();
      });

      li.appendChild(btn);
      fragment.appendChild(li);
    });

    historyList.appendChild(fragment);
  }

  function reuseHistoryItem(item) {
    errorState = false;
    const lastChar = expression.slice(-1);

    if (!justEvaluated && BINARY_OPERATORS.has(lastChar) && !item.rawResult.startsWith("-")) {
      expression += item.rawResult;
    } else {
      expression = item.expression;
    }

    justEvaluated = false;
    render();
  }

  /**
   * Mobile History Drawer Controls
   */
  function openMobileHistory() {
    historyPanel.classList.add("is-open");
    historyBackdrop.classList.add("is-open");
    historyToggleBtn.setAttribute("aria-expanded", "true");
  }

  function closeMobileHistory() {
    historyPanel.classList.remove("is-open");
    historyBackdrop.classList.remove("is-open");
    historyToggleBtn.setAttribute("aria-expanded", "false");
  }

  /**
   * Visual key press feedback for keyboard input
   */
  function flashKey(keyAttr) {
    const btn = keypad.querySelector(`.key[data-key="${CSS.escape(keyAttr)}"]`);
    if (!btn) {
      return;
    }
    btn.classList.add("is-pressed");
    setTimeout(() => btn.classList.remove("is-pressed"), 130);
  }

  // Event Listeners: Keypad Buttons
  keypad.addEventListener("click", (event) => {
    const button = event.target.closest("button.key");
    if (!button) {
      return;
    }

    const { value, action } = button.dataset;

    if (action === "clear") {
      handleClear();
    } else if (action === "delete") {
      handleDelete();
    } else if (action === "equals") {
      handleEquals();
    } else if (value !== undefined) {
      if (value >= "0" && value <= "9") {
        appendDigit(value);
      } else if (value === ".") {
        appendDecimal();
      } else if (value === "%") {
        appendPercent();
      } else if (BINARY_OPERATORS.has(value)) {
        appendOperator(value);
      }
    }
  });

  // Event Listeners: Copy & History
  copyBtn.addEventListener("click", copyResultToClipboard);
  clearHistoryBtn.addEventListener("click", clearHistory);
  historyToggleBtn.addEventListener("click", () => {
    if (historyPanel.classList.contains("is-open")) {
      closeMobileHistory();
    } else {
      openMobileHistory();
    }
  });
  closeHistoryBtn.addEventListener("click", closeMobileHistory);
  historyBackdrop.addEventListener("click", closeMobileHistory);

  // Event Listeners: Keyboard Support
  document.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }

    const { key } = event;

    if (key >= "0" && key <= "9") {
      event.preventDefault();
      appendDigit(key);
      flashKey(key);
      return;
    }

    if (key === ".") {
      event.preventDefault();
      appendDecimal();
      flashKey(".");
      return;
    }

    if (BINARY_OPERATORS.has(key)) {
      event.preventDefault();
      appendOperator(key);
      flashKey(key);
      return;
    }

    if (key === "%") {
      event.preventDefault();
      appendPercent();
      flashKey("%");
      return;
    }

    if (key === "Enter" || key === "=") {
      event.preventDefault();
      handleEquals();
      flashKey("Enter");
      return;
    }

    if (key === "Backspace") {
      event.preventDefault();
      handleDelete();
      flashKey("Backspace");
      return;
    }

    if (key === "Escape" || key === "Delete") {
      event.preventDefault();
      if (historyPanel.classList.contains("is-open")) {
        closeMobileHistory();
      } else {
        handleClear();
        flashKey("Escape");
      }
    }
  });

  // Initial render
  renderHistory();
  render();
})();
