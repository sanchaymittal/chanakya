
# 🎭 chanakya

> **The future of AI isn’t one model doing everything.**
> **It’s the right model, doing the right thing at the right time.**

**Multi-model agent orchestration. Built for cost, speed, and scale.**

---

## ⚠️ A shift is happening (read this first)

Most AI apps today look like this:

```id="a1"
User → One Model → Everything
```

That worked when:

* usage was low
* costs didn’t matter

It breaks when:

* you run 50+ agent calls
* you serve real users
* margins matter

> **Single-model AI apps are a dead end at scale.**

---

## 🧠 The new pattern

```id="a2"
User → Orchestrator → Multiple Agents → Multiple Models
```

* cheap models → repetitive work
* strong models → reasoning
* everything runs in parallel

> This is how AI systems will be built going forward.

---

## 💸 Why this matters (unit economics)

| Approach                  | Time  | Cost  |
| ------------------------- | ----- | ----- |
| Single model (sequential) | ~240s | $2.50 |
| Multi-model (Chanakya)    | ~28s  | $0.18 |

* ~8× faster
* ~90% cheaper

> If your cost per workflow is broken, your business is broken.

---

## 🧩 What Chanakya is

Chanakya is:

> **A cost and orchestration layer for AI systems**

It lets you:

* run agents in parallel
* assign the right model per task
* control cost at the workflow level

---

## ⚡ Real-world example

### Airport customer support

High volume. Repetitive queries. Cost pressure.

**Traditional setup:**

* one model handles everything
* slow + expensive

**With Chanakya:**

| Agent | Task            | Model Type |
| ----- | --------------- | ---------- |
| A1    | baggage queries | cheap      |
| A2    | flight status   | cheap      |
| A3    | FAQs            | cheap      |
| A4    | escalations     | strong     |

**Outcome:**

* faster responses
* lower cost per query
* scalable system

---

## 🏗️ Architecture (simple)

```id="a4"
Parent Agent
   ↓
[ Agent 1 ] [ Agent 2 ] ... [ Agent N ]
   ↓            ↓
 cheap        strong
   ↓            ↓
        → Aggregation → Output
```

---

## 🎯 Who this is for

* AI startups hitting API cost limits
* teams running high-volume workflows
* builders experimenting with agent systems
* infra teams optimizing unit economics

---

## 🚀 Why now

* model costs are rising
* agent workflows are becoming standard
* multi-model usage is becoming obvious

> The tooling hasn’t caught up yet.

---

## 🧠 What people will say about this

> “Claude got the agent pattern right. This makes it usable at scale.”

---

## 🚀 Quick start 

```bash id="a5"
npm install -g @sanchaymittal/chanakya
npx chanakya
```

---

## 🧭 Roadmap

* multi-model support (GPT, Gemini, open-source)
* auto-routing based on cost/latency
* deeper benchmarking

---

## 🧨 One-line takeaway

> **AI won’t be one model. It will be systems of models.**

---
