const captions = {
  stats: document.querySelector(".caption").textContent,
  bills:
    "生鲜 86.50 元，地铁 4 元，再加上早上记过的咖啡，全天支出 108.50 元。谁花的、从哪张卡扣的，都能查。",
  accounts:
    "港币旅行金、美元存款各记原币，净资产按汇率折成人民币。缺汇率的币种会单独提示，暂不计入合计。",
  subscriptions:
    "月付的云盘和年付的会员，统一折成月均费用。快到续费日，提前提醒你决定要不要继续订。",
};

function showScreen(link, name, alt) {
  const image = link.querySelector("img");
  image.alt = alt;
  link.href = image.src = "assets/screens/" + name + ".png";
}

const views = document.querySelectorAll("[data-view]");
for (const view of views) {
  view.addEventListener("click", () => {
    for (const button of views) button.setAttribute("aria-pressed", String(button === view));
    document.querySelector(".caption").textContent = captions[view.dataset.view];
    for (const [device, label] of [
      ["desktop", "桌面端"],
      ["mobile", "手机端"],
    ]) {
      const link = document.querySelector(
        device === "desktop" ? ".devices .desktop" : ".devices .phone",
      );
      showScreen(
        link,
        device + "-" + view.dataset.view,
        "放大" + label + view.textContent + "截图",
      );
    }
  });
}

for (const method of document.querySelectorAll(".methods details")) {
  method.addEventListener("toggle", () => {
    if (method.open) {
      showScreen(
        document.querySelector("#assistants .phone"),
        method.dataset.image,
        method.dataset.alt,
      );
    }
  });
}

const demo = document.getElementById("demo");
const dialog = document.querySelector("dialog");
const video = dialog.querySelector("video");
if (typeof dialog.showModal === "function" && video.canPlayType("video/mp4")) {
  const play = () => {
    dialog.showModal();
    // 从 README 打开时浏览器可能要求用户手动播放。
    video.play().catch(() => {});
  };
  demo.addEventListener("click", (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    play();
  });
  dialog.addEventListener("close", () => {
    video.pause();
    if (location.hash === "#demo")
      history.replaceState(null, "", location.pathname + location.search);
    demo.focus({ preventScroll: true });
  });
  if (location.hash === "#demo") play();
}

const copy = document.getElementById("copy");
const command = document.querySelector(".command code");
let reset;
copy.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(command.textContent);
    copy.textContent = "已复制";
  } catch {
    const range = document.createRange();
    range.selectNodeContents(command);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    copy.textContent = "请手动复制";
  }
  clearTimeout(reset);
  reset = setTimeout(() => (copy.textContent = "复制"), 2200);
});
