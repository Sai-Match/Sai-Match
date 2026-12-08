document.getElementById("showRegisterLink").addEventListener("click", (event) => {
    event.preventDefault();
    document.getElementById("loginForm").classList.add("hidden");
    document.getElementById("registerForm").classList.remove("hidden");
});

document.getElementById("showLoginLink").addEventListener("click", (event) => {
    event.preventDefault();
    document.getElementById("registerForm").classList.add("hidden");
    document.getElementById("loginForm").classList.remove("hidden");
});
