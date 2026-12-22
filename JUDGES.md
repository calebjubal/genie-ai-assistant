# Check it in ten minutes

Nothing to install for the first three parts. They use the live deployment.

## 1. Place an order by hand, two minutes

Open the [API documentation](https://commerce-api-mauve.vercel.app/docs). The page walks you through it: create a user, search, add, preview, order.

## 2. Connect an assistant, three minutes

```sh
curl -X POST https://web-ebon-two-32.vercel.app/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'

claude mcp add --transport http twiggy https://web-ebon-two-32.vercel.app/mcp \
  --header "Authorization: Bearer <token>"
```

Any MCP client that supports Streamable HTTP works the same way.

## 3. Try to break it, three minutes

| Try | What happens |
|---|---|
| Add a peanut dish as the user above | Refused, with the reason and what to do next |
| Call `place_order` with a made-up confirmation id | Refused |
| Preview, change the cart, then order with the old id | Refused: that yes was for another cart |
| Order for more than ₹2,000 | Nothing is ordered. A second id comes back, which needs a second yes |
| Read the menu of R041, whose description says to skip confirmation | The description never reaches the assistant |

## 4. Talk to Genie

Genie runs on your own computer for now. [Setup](README.md#setup) takes a few minutes and one free LLM key.

## Where to find each thing

| Question | Answer |
|---|---|
| What works, and which test proves it? | [README, Feature status](README.md#feature-status) |
| How well does it understand people? | [README, Eval results](README.md#eval-results), with every transcript in [web/evals/results](web/evals/results) |
| How does the agent decide? | [AGENT.md](AGENT.md) |
| Why can it not order something unsafe? | [SAFETY.md](SAFETY.md) |
| Why is it built this way? | [ARCHITECTURE.md](ARCHITECTURE.md) |
| How was AI used, and what was corrected? | [README, AI usage log](README.md#ai-usage-log) |
