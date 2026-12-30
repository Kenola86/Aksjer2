# Kenneth og Marielles aksjeoversikt 2027 (Vercel)

## Oppsett på Vercel
1. Pakk ut filene i et nytt eller eksisterende GitHub-repo (`index.html`, `package.json`, `vercel.json`, `api/`).
2. Gå til [vercel.com](https://vercel.com) → **Add New…** → **Project** → velg GitHub-repoet og klikk **Deploy**.
3. For sky-synkronisering mellom PC og mobil: gå til prosjektet ditt i Vercel → **Storage** → **Create Database / Store** → velg **Blob** → koble den til prosjektet.
4. Klikk **Redeploy** én gang under **Deployments**, slik at miljøvariabelen `BLOB_READ_WRITE_TOKEN` blir aktivert.
