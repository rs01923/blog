document.querySelectorAll("div.highlighter-rouge").forEach((block) => {
  const pre = block.querySelector("pre");
  block.classList.add("collapsed");
  if (pre.scrollHeight <= pre.clientHeight) {
    block.classList.remove("collapsed");
    return;
  }

  const toggle = document.createElement("button");
  toggle.className = "code-toggle";
  toggle.textContent = "Show more";
  toggle.addEventListener("click", () => {
    const collapsed = block.classList.toggle("collapsed");
    toggle.textContent = collapsed ? "Show more" : "Show less";
  });
  block.after(toggle);
});
