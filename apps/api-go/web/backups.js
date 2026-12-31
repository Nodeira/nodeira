// Clear after the browser captures form data, including when the result is a file.
document.querySelector("form").addEventListener("formdata", () => {
  document.querySelector("#token").value = "";
});
