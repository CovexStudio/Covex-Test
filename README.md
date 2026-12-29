# Covex Test

Write a Kaspa covenant rule, check which inputs it accepts and design the page people will use. Covex Test keeps the rule, page source and repeatable checks in one editable project.

[Explore the workspace](docs/showcase/README.md) · [Build and verify](docs/standalone.md) · [Inspect public records](docs/protocol-lab.md)

![Covex Test home in Local simulation with controls to start a project, open a file or find a test feature](docs/showcase/home.png)

## Try a rule with two outcomes

Choose **Local simulation** and **New project**. In **Build**, enter `7 OpEqual` as Kaspa script and select **Compile script**. The two bytes `5787` push the number seven and compare it with the starting value.

Enter `7` under **Starting number** and select **Run simulation**. The model allows it. Choose **Keep this check**, then repeat with `8`. The model refuses it. Keep this second check and select **Save**. After editing and recompiling the rule, choose **Run saved checks** to compare both outcomes.

This example exercises the browser’s numeric model. A matching result cannot establish that a node would accept a transaction. [See the two saved checks](docs/showcase/build.png) or [read the browser test](frontend/test-app/check-workspace.mjs).

## Design the interaction

Use **Design** to arrange elements, edit their text and adjust spacing. Open **Studio** to work directly with HTML, CSS and the supported JavaScript subset. Try different sample states and amounts in the isolated preview, then check how the page reads at narrow widths.

**Save** keeps a draft in this browser under the selected environment. **Export editable project** writes a portable copy of the source and checks. Review the file before sharing it. **Import as new draft** opens a separate copy. Clearing browser storage can remove local drafts.

## Know what the results mean

**Local simulation** works without a wallet or node. Selecting another environment changes the project context. It never grants access to a network. The test application cannot sign, broadcast, settle or recover funds. Keep private keys, recovery phrases and credentials out of every project and report.

| Question | Where to look |
| --- | --- |
| Which bytes carry data, and which are instructions? | [Lab examples and format limits](docs/protocol-lab.md) |
| Do the reported outputs add up in whole sompi? | [Output review with a worked example](docs/outputs.md) |
| What travels with an editable project? | [Project format and validation](frontend/src/lib/editableSource.js) |
| What can the status service read? | [Read-only service contract](scripts/test-lab-service/README.md) |

## Build from this checkout

Use a clean checkout with Python 3.12, Node.js 22.22.0 and npm 10.9.4. The frontend has its own lockfile and builds independently of the production site.

```sh
python3 -IB tools/extract.py
cd frontend
npm ci --ignore-scripts --no-audit --fund=false
npm run lint
npm run test:hosted
COVEX_COMMIT_SHA="$(git rev-parse --verify HEAD)" npm run build:test-site
```

The build writes `frontend/dist-test`. Follow the [verification guide](docs/standalone.md) for the service tests and isolated HTTPS rehearsal. The [operator guide](deploy/test/README.md) covers release identity, deployment checks and rollback.

## License

The code is available under the [MIT License](LICENSE). Inter and JetBrains Mono have [separate font licenses](licenses/README.md).
