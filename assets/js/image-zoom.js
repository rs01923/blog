const overlay = document.createElement("div");
overlay.className = "image-zoom";
const zoomed = document.createElement("img");
overlay.append(zoomed);
document.body.append(overlay);

const close = () => overlay.classList.remove("open");

overlay.addEventListener("click", close);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") close();
});

document.querySelectorAll(".post-content img").forEach((image) => {
  image.classList.add("zoomable");
  image.addEventListener("click", () => {
    zoomed.src = image.currentSrc || image.src;
    zoomed.alt = image.alt;
    overlay.classList.add("open");
  });
});
