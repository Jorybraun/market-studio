export default function Login() {
  return (
    <main
      style={{ maxWidth: 420, margin: "4rem auto", fontFamily: "sans-serif" }}
    >
      <h1>Market Studio</h1>
      <p>This deployment is private. Enter the access token.</p>
      <form method="post" action="/api/login">
        <label>
          Access token
          <input
            name="token"
            type="password"
            autoComplete="current-password"
            required
            minLength={32}
            style={{ display: "block", width: "100%", margin: "0.5rem 0 1rem" }}
          />
        </label>
        <button type="submit">Sign in</button>
      </form>
    </main>
  );
}
