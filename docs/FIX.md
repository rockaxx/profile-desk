# Forum Anti-Spam Analysis & Registration Automation

## 1. Identified Causes of Spam Flagging

During our investigation, we identified several reasons why
our accounts were being flagged as spam.

### 1.1. IP Address Reputation

Our original proxy infrastructure used a VPN hosted by
**Windscribe**. We discovered that Windscribe IP addresses
were frequently flagged as spam or bot traffic.

Therefore, we started using VPS and Gateway proxy IP addresses
without relying on Windscribe.

Our current infrastructure consists of:

| Connection | Provider |
|---|---|
| Gateway Proxy | PRIVATEBYTE |
| VPS Proxy | DediRock |
| Direct Connection | Home network without VPN or IP masking |

The Gateway proxy can occasionally get flagged as spam.
Our original approach involved testing alternative connections,
including the VPS proxy and our direct home network connection.

### 1.2. Email Reputation and Forum Behavior

We discovered that IP reputation was not the only reason
why accounts were being flagged.

Other factors included:

- Frequent usage of the same email address.
- Registration attempts from different IP addresses.
- User behavior on the forum.
- Previous spam reports associated with an email address.
- External databases containing email reputation records
  or leaked information.

For example, attempting to register with the same email
address from two or three different IP addresses may
trigger spam detection.

For our email infrastructure, we selected two providers:

- **Proton Mail**
- **Gmail**

### 1.3. Anti-Spam Engineering

We also investigated anti-spam systems from a technical
and engineering perspective.

Our research included analyzing forum network behavior,
identifying APIs responsible for spam and bot detection,
and experimenting with manipulated and faked API responses.

This was investigated as an additional technical approach
alongside IP and email reputation analysis.


* This step is not needed to do, if other solutions work, like changing the proxy and email.

---

## 2. Forum Registration Automation Application

To make the account registration process significantly
easier, we developed a dedicated automation application.

The application combines browser automation, proxy management,
account configuration, AI-powered response evaluation,
and automated queue processing.

### 2.1. Application Configuration

The application accepts the following input parameters:

| Parameter | Description |
|---|---|
| Forum Target | Target forum URL |
| Primary Email | Primary email address |
| Primary Username | Primary account username |
| Primary Password | Primary account password |
| Secondary Email | Secondary email address |
| Secondary Username | Secondary account username |
| Secondary Password | Secondary account password |
| Proxies | Three configured proxy connections |

### 2.2. Browser Infrastructure

For browser automation, we selected **Camoufox**,
a Firefox-based browser developed for automation
and anti-detection purposes.

The browser contains modifications to the original Firefox
source code and is specifically designed for automated
browser environments.

Source for the browser you can find here: https://github.com/daijro/camoucat

### 2.3. Proxy Rotation Algorithm

As part of the application, we developed a proxy rotation
algorithm that manages the configured proxy connections.

The application combines proxy management with browser
automation and registration outcome evaluation.

### 2.4. AI-Powered Registration Evaluation

After a registration attempt, the page response is sent
to **Gemini AI** for evaluation.

Gemini classifies the registration outcome into one
of the following categories:

| Status | Description |
|---|---|
| Successful | Registration completed successfully |
| Email Verification | Waiting for email verification |
| Pending Approval | Waiting for moderator or administrator approval |
| Spam Blocked | Registration blocked by the anti-spam system |

This integration allows the application to automatically
evaluate registration outcomes without requiring manual
inspection of every response.

Also to AI is used to fill in black inputs of registration like for example random antibot questions: "enter 22+5=", "spell woodwork reversed" etc.., or filling in questions like "Why you chose to join our forum.."

### 2.5. Automation Queue

The automation system also supports multiple forum targets
through a centralized automation queue.

The application manages browser sessions, configured
credentials, proxy connections, and AI-based evaluation.

After completing its current task, the application
automatically proceeds to the next forum in the queue.

---

## 3. Application Screenshots

![Application Screenshot 1](image.png)

![Application Screenshot 2](image-1.png)

![Application Screenshot 3](image-2.png)

![Application Screenshot 4](image-3.png)

![Application Screenshot 5](image-4.png)

![Application Screenshot 6](image-5.png)


![alt text](image-6.png)

![alt text](image-7.png)

![alt text](image-8.png)