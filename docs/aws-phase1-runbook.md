# AWS Phase 1 runbook: one EC2 server, public demo URL, by hand

Every step has two ways to do it: **Console** (the AWS website) and **CLI**
(the `aws` command). Do one or the other for each step; they produce the same
thing. Doing a step in the Console first, then reading the CLI version, is a
good way to learn what each setting means.

Console button names change now and then. If a label differs slightly, look
for the closest match.

## The design

```
Instructors ──> https://main-xxxx.amplifyapp.com      (Angular UI, hosted by Amplify, password-protected)
      │
      └─ the UI calls ──> https://dxxxx.cloudfront.net (CloudFront: public HTTPS address of the API)
                                   │  plain HTTP + a secret header
                                   ▼
              ONE EC2 server (Docker Compose, Elastic IP)
                Caddy :80 ── /api/copilotkit* ─> chat
                          └─ /api/resumes*    ─> upload-api
                indexer (no port, pulls work from the queue)
                qdrant (vector database, no port open to the outside)

upload-api ──> S3 bucket + SQS queue ──> indexer ──> qdrant (same server)
chat and indexer ──> OpenAI
```

**Why one EC2 server and not ECS:** it is the same thing you already ran with
`docker compose up` on your laptop, so there is much less new to learn, and it
is cheaper (no load balancer). The images, queue, bucket, secrets, Amplify
and CloudFront all stay the same if you later move to ECS Fargate. The
**appendix** at the end has the ECS steps ready for that day.

**About the public IP:** the server has one fixed public address (an Elastic IP)
because CloudFront has to reach it. Its firewall (security group `tm-server`)
accepts port 80 only from CloudFront's address range, and port 22 (SSH) only
from your own IP. On top of that, Caddy (the front door on the server) refuses
any request that doesn't carry a secret header that only *your* CloudFront
distribution adds. So a stranger hitting the server directly gets nothing.

Instructors reach the app through two AWS front doors that are *meant* to be
public: Amplify (the website) and CloudFront (the API).

### Words you'll see
- **VPC**: your private network in AWS.
- **Subnet**: a slice of the VPC in one availability zone (AZ). *Public* means
  its route table sends internet traffic to the internet gateway. *Private*
  means it has no route to the internet at all.
- **Security group (SG)**: a firewall attached to a resource. You list what's
  allowed in; replies are allowed automatically.
- **EC2 instance**: a virtual machine you rent by the hour. **AMI** is the
  operating-system image it starts from.
- **Elastic IP**: a public IP address that stays yours. A normal public IP
  changes every time the instance is stopped and started.
- **IAM role / instance profile**: a set of permissions the server can use
  without any access keys. An *instance profile* is how a role is attached to
  an EC2 instance.
- **SSH**: logging in to the server's terminal from your laptop, using a key
  file.
- **Docker Compose**: starts several containers from one YAML file.
- **Caddy**: a small web server. Here it is the front door: it takes requests on
  port 80 and passes each to the right container.
- **CloudFront**: AWS's global front door. It gives your API an `https://...cloudfront.net`
  address and forwards requests to your server.
- **Amplify Hosting**: AWS's website hosting. You upload the built Angular app
  and get an `https://...amplifyapp.com` address with a password option.
- **CORS**: a browser rule. A page on one address (Amplify) may only call an API
  on another address (CloudFront) if the API says that page is allowed.

### Two prerequisites
1. **The SQS code change** is done: the apps now use SQS instead of Kafka.
   Run `npm install` in the project root and in `nest-backend` before building
   images, so the lockfiles are current.
2. **Region.** Pick one region and use it for everything. All commands below
   use `$REGION`.

### Safety, since the demo is public
- The Angular site gets a **username and password** (Amplify, step 9b). The
  API address itself is *not* password-protected, because browsers calling it
  from the site can't easily send a password. Anyone who learns the API address
  could call it, and your OpenAI key pays for chat calls. So:
  1. **Set a monthly spending limit on your OpenAI account** (Settings →
     Billing → Limits).
  2. **Demo with fake resumes only.** Resumes are personal data. Also note that
     CloudFront talks to the server over plain HTTP (the server has no
     certificate), so uploaded files cross the internet unencrypted on that one
     hop. Another reason to use fake data.
  3. **Tear it all down after grading** (the last section).
- Share the Amplify address and the password. Don't share the API address.

### Rough cost per day (my estimate from us-east-1 list prices; check the AWS Pricing Calculator)
While the server is running:

| Item | Per day |
|---|---|
| EC2 `t4g.large` (2 vCPU, 8 GB, ARM; runs Qdrant too) | about $1.61 |
| 30 GB disk (EBS gp3) | about $0.08 |
| Public IPv4 address ($0.005/hour) | about $0.12 |
| Secrets Manager (2 secrets) | about $0.03 |
| **Total** | **about $1.85 per day** |

With a `t4g.medium` (4 GB) the total is about **$1.05 per day**. That is enough
for a light demo, but check memory with `docker stats` (step 12).

**When the billing starts:** steps 0 to 9b cost almost nothing (a few cents a
day). The server and its address start billing at step 10. So do steps 0 to 9b
whenever you like, and steps 10 to 15 close to your demo date.

Not included: OpenAI usage, logs, and data sent out to the internet (small at demo traffic). CloudFront and
Amplify hosting add little.

**To pause:** stop the instance (Console: select it → Instance state → Stop, or
`aws ec2 stop-instances --instance-ids $INSTANCE_ID`). That stops the $1.61 for
the server. The disk, the Elastic IP and the secrets still bill, about $0.23 per
day. When you start it again, the containers come back by themselves and the
address stays the same.

---

## Step 0: Set up your machine and account

**Why:** you need a safe login, the CLI, Docker and Node before anything
else.

1. **Don't use the root login for work.** Sign in as root once, turn on MFA
   (Account menu → Security credentials → Assign MFA device), then create a
   working identity:
   - Console: **IAM → Users → Create user**, tick "Provide user access to the
     AWS Management Console", attach policy `AdministratorAccess`, and turn on
     MFA for it. (Admin is acceptable for a personal learning account only.)
   - Then **IAM → Users → (your user) → Security credentials → Create access
     key → Command Line Interface** and save the key pair somewhere safe.
2. **Set a billing alarm:** Console → **Billing and Cost Management → Budgets →
   Create budget → Zero spend / Monthly cost budget** (for example $50) with
   your email.
3. **Install the tools** (macOS):
   ```bash
   brew install awscli
   aws --version
   ```
   Docker Desktop must be running. You also need Node 20 or later and `zip`
   (already on a Mac) to build and upload the Angular app.
4. **Log in the CLI:**
   ```bash
   aws configure          # paste the access key, secret, your region, output "json"
   aws sts get-caller-identity   # shows your account and user: proves login works
   ```
5. **Set shell variables.** They disappear when you close the terminal, so the
   `save` helper writes each one to `~/tm-env.sh`. In a new terminal, run
   `source ~/tm-env.sh` to get them all back.
   ```bash
   save() { echo "export $1=\"$(eval echo \$$1)\"" >> ~/tm-env.sh; }
   export REGION=us-east-1                      # use your region
   export ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
   export BUCKET=talent-match-resumes-$ACCOUNT_ID   # bucket names are global, so this adds your account ID
   export REG=$ACCOUNT_ID.dkr.ecr.$REGION.amazonaws.com
   for v in REGION ACCOUNT_ID BUCKET REG; do save $v; done
   export AWS_DEFAULT_REGION=$REGION; save AWS_DEFAULT_REGION
   ```
   In the Console, check the region selector at the top right shows the same
   region before every step. Resources in another region are invisible.

---

## Step 1: Network (VPC and subnets)

**What:** a VPC with 2 public subnets and 2 private subnets across 2
availability zones. **Why:** the server goes in a public subnet so it can be
reached by CloudFront and can make outgoing calls (OpenAI, AWS)
through the internet gateway, without paying for a NAT gateway. The private
subnets are **not used by this runbook**. They cost nothing and are only needed
if you upgrade to ECS later (the appendix uses them for an internal load
balancer).

### Console (one wizard does it all)
1. **VPC → Create VPC → "VPC and more".**
2. Name tag: `tm`. IPv4 CIDR: `10.0.0.0/16`.
3. Number of AZs: **2**. Public subnets: **2**. Private subnets: **2**.
4. NAT gateways: **None** (this is what saves the money).
5. VPC endpoints: **None**.
6. DNS options: tick both "Enable DNS hostnames" and "Enable DNS resolution".
7. **Create VPC.**
8. Note the VPC ID and the **public** subnet IDs (the server uses the first).
   VPC → Subnets; names contain `public` or `private`.

### CLI
```bash
tag() { aws ec2 create-tags --resources "$1" --tags Key=Name,Value="$2"; }

VPC_ID=$(aws ec2 create-vpc --cidr-block 10.0.0.0/16 --query Vpc.VpcId --output text)
tag $VPC_ID tm-vpc
aws ec2 modify-vpc-attribute --vpc-id $VPC_ID --enable-dns-hostnames   # gives the server a public DNS name (CloudFront needs one)

AZ1=$(aws ec2 describe-availability-zones --query 'AvailabilityZones[0].ZoneName' --output text)
AZ2=$(aws ec2 describe-availability-zones --query 'AvailabilityZones[1].ZoneName' --output text)

PUB1=$(aws ec2 create-subnet --vpc-id $VPC_ID --cidr-block 10.0.0.0/24  --availability-zone $AZ1 --query Subnet.SubnetId --output text)
PUB2=$(aws ec2 create-subnet --vpc-id $VPC_ID --cidr-block 10.0.1.0/24  --availability-zone $AZ2 --query Subnet.SubnetId --output text)
PRIV1=$(aws ec2 create-subnet --vpc-id $VPC_ID --cidr-block 10.0.10.0/24 --availability-zone $AZ1 --query Subnet.SubnetId --output text)
PRIV2=$(aws ec2 create-subnet --vpc-id $VPC_ID --cidr-block 10.0.11.0/24 --availability-zone $AZ2 --query Subnet.SubnetId --output text)
tag $PUB1 tm-public-1; tag $PUB2 tm-public-2; tag $PRIV1 tm-private-1; tag $PRIV2 tm-private-2

# Internet gateway: the VPC's door to the internet (in and out)
IGW_ID=$(aws ec2 create-internet-gateway --query InternetGateway.InternetGatewayId --output text)
aws ec2 attach-internet-gateway --internet-gateway-id $IGW_ID --vpc-id $VPC_ID

# Public route table: internet traffic goes to the internet gateway
PUB_RT=$(aws ec2 create-route-table --vpc-id $VPC_ID --query RouteTable.RouteTableId --output text)
aws ec2 create-route --route-table-id $PUB_RT --destination-cidr-block 0.0.0.0/0 --gateway-id $IGW_ID
aws ec2 associate-route-table --route-table-id $PUB_RT --subnet-id $PUB1
aws ec2 associate-route-table --route-table-id $PUB_RT --subnet-id $PUB2

# Private route table: no route to the internet at all (it only has the built-in local route)
PRIV_RT=$(aws ec2 create-route-table --vpc-id $VPC_ID --query RouteTable.RouteTableId --output text)
aws ec2 associate-route-table --route-table-id $PRIV_RT --subnet-id $PRIV1
aws ec2 associate-route-table --route-table-id $PRIV_RT --subnet-id $PRIV2

for v in VPC_ID PUB1 PUB2 PRIV1 PRIV2 IGW_ID PUB_RT PRIV_RT; do save $v; done
```

---

## Step 2: Security group (the server's firewall)

**What:** one firewall for the server. **Why:** only CloudFront should reach the
web port, and only you should be able to log in.

| Port | Allowed from | Why |
|---|---|---|
| 80 (HTTP) | CloudFront's address list (`com.amazonaws.global.cloudfront.origin-facing`) | CloudFront forwards API requests here |
| 22 (SSH) | your current IP address only | so you can log in to set things up |

New security groups allow all outbound traffic by default. Leave that: the
server needs to reach OpenAI, S3 and SQS.

Two things to know. First, CloudFront's address list is shared by *every*
CloudFront customer, which is why Caddy also checks a secret header (step 11).
Second, your home IP changes now and then; if SSH later times out, update the
port 22 rule (step 15 table).

### Console
**EC2 → Security Groups → Create security group.** Name `tm-server`, VPC `tm-vpc`.
Inbound rules:
1. Type **HTTP**, port 80. In the **Source** dropdown choose **Prefix lists**
   (not "Anywhere") → select `com.amazonaws.global.cloudfront.origin-facing`.
2. Type **SSH**, source **My IP**.

Create it.

### CLI
```bash
SG_SERVER=$(aws ec2 create-security-group --group-name tm-server --description "talent-match server" --vpc-id $VPC_ID --query GroupId --output text)

CF_PL=$(aws ec2 describe-managed-prefix-lists --filters Name=prefix-list-name,Values=com.amazonaws.global.cloudfront.origin-facing \
  --query 'PrefixLists[0].PrefixListId' --output text)
MY_IP=$(curl -s https://checkip.amazonaws.com)

aws ec2 authorize-security-group-ingress --group-id $SG_SERVER \
  --ip-permissions "IpProtocol=tcp,FromPort=80,ToPort=80,PrefixListIds=[{PrefixListId=$CF_PL,Description=CloudFront}]"
aws ec2 authorize-security-group-ingress --group-id $SG_SERVER \
  --ip-permissions "IpProtocol=tcp,FromPort=22,ToPort=22,IpRanges=[{CidrIp=$MY_IP/32,Description=my-laptop}]"
save SG_SERVER
```

---

## Step 3: S3 bucket for resumes

**What:** private storage for uploaded resumes. **Why:** the upload API writes
here; the indexer reads from here.

### Console
1. **S3 → Create bucket.** Name: `talent-match-resumes-<your account ID>`. Region: yours.
2. Keep **Block all public access** ticked. Keep default encryption (SSE-S3).
3. **Bucket Versioning: Enable.** (Keeps old copies if a file is overwritten.)
4. **Create bucket.**

### CLI
```bash
aws s3api create-bucket --bucket $BUCKET --region $REGION \
  --create-bucket-configuration LocationConstraint=$REGION     # for us-east-1, leave this flag out
aws s3api put-public-access-block --bucket $BUCKET --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-versioning --bucket $BUCKET --versioning-configuration Status=Enabled
```

---

## Step 4: SQS queue and dead-letter queue (DLQ)

**What:** the upload API puts a message on `resume-uploaded` for each resume;
the indexer takes messages off it. If a message fails 3 times, SQS moves it to
the DLQ so a bad file doesn't block the rest. **Why:** this replaces Kafka.

Settings explained: *visibility timeout* (5 min) is how long a message stays
hidden from other workers while one processes it; it must be longer than the
slowest indexing run. *Long polling* (20 s) makes the consumer wait for
messages instead of asking constantly.

### Console
1. **SQS → Create queue → Standard.** Name `resume-uploaded-dlq`. Message
   retention: **14 days**. Create.
2. **Create queue → Standard.** Name `resume-uploaded`. Visibility timeout:
   **5 minutes**. Receive message wait time: **20 seconds**.
3. In the same form, **Dead-letter queue: Enabled** → choose `resume-uploaded-dlq`
   → **Maximum receives: 3**. Create.
4. Open each queue and copy its **URL** and **ARN**.

### CLI
```bash
DLQ_URL=$(aws sqs create-queue --queue-name resume-uploaded-dlq \
  --attributes MessageRetentionPeriod=1209600 --query QueueUrl --output text)
DLQ_ARN=$(aws sqs get-queue-attributes --queue-url $DLQ_URL --attribute-names QueueArn --query Attributes.QueueArn --output text)

cat > attrs.json <<EOF
{"VisibilityTimeout":"300","ReceiveMessageWaitTimeSeconds":"20",
 "RedrivePolicy":"{\"deadLetterTargetArn\":\"$DLQ_ARN\",\"maxReceiveCount\":\"3\"}"}
EOF
QUEUE_URL=$(aws sqs create-queue --queue-name resume-uploaded --attributes file://attrs.json --query QueueUrl --output text)
QUEUE_ARN=$(aws sqs get-queue-attributes --queue-url $QUEUE_URL --attribute-names QueueArn --query Attributes.QueueArn --output text)
for v in DLQ_URL DLQ_ARN QUEUE_URL QUEUE_ARN; do save $v; done
```

---

## Step 5: Qdrant (the vector database), on the server

**What:** Qdrant holds the searchable resume chunks. **Why here:** it runs as a
fifth container on your server (it is in `deploy/ec2/docker-compose.yml`), with
its data on the server's disk. That costs nothing extra and needs no signup.
(Qdrant Cloud's free tier is sometimes unavailable, which is why this runbook
doesn't depend on it.)

Things to know:
- Qdrant publishes **no port** to the outside. Only the other containers can
  reach it, by the name `qdrant`. It also requires an API key.
- The data lives in a Docker volume on the server's disk. It survives restarts
  and stopping the instance, but **not** terminating it (see the teardown). It
  is rebuildable: `npm run reindex` re-creates it from the files in S3.
- The server runs Qdrant `v1.20.3`, the same version as your local setup, so
  BM25 search works the same way.
- You don't create anything in this step except an API key, which you make up.
  Generate one and keep it for step 6:
  ```bash
  openssl rand -hex 24
  ```

```bash
export QDRANT_URL="http://qdrant:6333"      # the container's name on the server's private Docker network
save QDRANT_URL
```

---

## Step 6: Secrets Manager (API keys)

**What:** store the OpenAI key and the Qdrant key (the random string from step 5) safely. **Why:** in step 11 the
server reads them from here with its own IAM role, so the keys never appear in
your images, your compose file, git, or your laptop's files.

### Console
**Secrets Manager → Store a new secret → Other type of secret →** open the
**Plaintext** tab → paste only the key → Next → name `talent-match/openai-api-key`
→ Next → Next → **Store**. Repeat for `talent-match/qdrant-api-key`. Open each
and copy its **Secret ARN**.

### CLI
```bash
aws secretsmanager create-secret --name talent-match/openai-api-key --secret-string 'sk-...'
aws secretsmanager create-secret --name talent-match/qdrant-api-key --secret-string '...'

OPENAI_SECRET_ARN=$(aws secretsmanager describe-secret --secret-id talent-match/openai-api-key --query ARN --output text)
QDRANT_SECRET_ARN=$(aws secretsmanager describe-secret --secret-id talent-match/qdrant-api-key --query ARN --output text)
for v in OPENAI_SECRET_ARN QDRANT_SECRET_ARN; do save $v; done
```
Your key is now in your shell history. After this step, run `history -c` or
open a new terminal.

---

## Step 7: Container images (ECR)

ECR is AWS's private image registry. The server pulls your images from there.

### Console: create the repositories
**ECR → Repositories → Create repository.** Private. Names:
`talent-match-chat`, `talent-match-upload-api`, `talent-match-indexer`. Turn on
**Scan on push**. Open a repository and click **View push commands** to see the
exact commands for your account.

### CLI: create, log in, build, push
```bash
for r in chat upload-api indexer; do
  aws ecr create-repository --repository-name talent-match-$r --image-scanning-configuration scanOnPush=true
done
aws ecr get-login-password | docker login --username AWS --password-stdin $REG

# Run these from the project root. The server in step 10 is ARM (Graviton), so build arm64.
# On an Intel laptop, Docker Desktop still builds arm64 images, just more slowly.
docker build --platform linux/arm64 -f Dockerfile.chat    -t $REG/talent-match-chat:v1 .
docker build --platform linux/arm64 -f Dockerfile.indexer -t $REG/talent-match-indexer:v1 .
docker build --platform linux/arm64 -t $REG/talent-match-upload-api:v1 nest-backend
for r in chat indexer upload-api; do docker push $REG/talent-match-$r:v1; done
```
The images upload from your laptop to AWS, so the first push can take a while.

---

## Step 8: IAM role for the server

**What:** an IAM role the server can use, with no access keys. The containers
on the server pick it up automatically. **Why:** the apps need S3, SQS and the
secrets, and keys on a server are a leak waiting to happen.

| Allowed | On |
|---|---|
| pull images | your ECR repositories (AWS-managed policy `AmazonEC2ContainerRegistryReadOnly`) |
| read secrets | the 2 secrets |
| `s3:PutObject`, `s3:GetObject` | `resumes/*` in your bucket |
| receive, delete, send | the `resume-uploaded` queue |
| send | the DLQ |
| write logs | the `/ecs/talent-match-*` log groups |

One limit to know about: all containers on the server share this role, so the
chat container *could* read S3 even though it doesn't need to. ECS gives each
service its own role (appendix A2). For a capstone this is acceptable.

### Console
**IAM → Roles → Create role → AWS service →** use case **EC2** → Next. Attach
`AmazonEC2ContainerRegistryReadOnly` → Next → name `tm-ec2` → Create role. Then
open the role → **Add permissions → Create inline policy → JSON** → paste the
`p-server.json` content from the CLI section below (replace the `$...` parts
with your values) → name it `server-access`. The Console creates the
instance profile for you with the same name.

### CLI
```bash
cat > trust-ec2.json <<'EOF'
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ec2.amazonaws.com"},"Action":"sts:AssumeRole"}]}
EOF
cat > p-server.json <<EOF
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":"secretsmanager:GetSecretValue","Resource":["$OPENAI_SECRET_ARN","$QDRANT_SECRET_ARN"]},
 {"Effect":"Allow","Action":["s3:PutObject","s3:GetObject"],"Resource":"arn:aws:s3:::$BUCKET/resumes/*"},
 {"Effect":"Allow","Action":["sqs:SendMessage","sqs:ReceiveMessage","sqs:DeleteMessage","sqs:ChangeMessageVisibility","sqs:GetQueueAttributes"],"Resource":"$QUEUE_ARN"},
 {"Effect":"Allow","Action":"sqs:SendMessage","Resource":"$DLQ_ARN"},
 {"Effect":"Allow","Action":["logs:CreateLogStream","logs:PutLogEvents"],"Resource":"arn:aws:logs:$REGION:$ACCOUNT_ID:log-group:/ecs/talent-match-*:*"}]}
EOF

aws iam create-role --role-name tm-ec2 --assume-role-policy-document file://trust-ec2.json
aws iam attach-role-policy --role-name tm-ec2 --policy-arn arn:aws:iam::aws:policy/AmazonEC2ContainerRegistryReadOnly
aws iam put-role-policy --role-name tm-ec2 --policy-name server-access --policy-document file://p-server.json

# An "instance profile" is the wrapper that lets an EC2 instance use a role
aws iam create-instance-profile --instance-profile-name tm-ec2
aws iam add-role-to-instance-profile --instance-profile-name tm-ec2 --role-name tm-ec2
```
If the S3 folder prefix in your `.env` isn't `resumes`, change `resumes/*` in
the policy to match `AWS_S3_RESUME_PREFIX`.

---

## Step 9: Log groups

**What:** where container output (`console.log`) goes. **Why:** the logs
survive even if the server is replaced, and you can read them from your laptop
with `aws logs tail`.

### Console
**CloudWatch → Logs → Log groups → Create log group.** Names `/ecs/talent-match-chat`,
`/ecs/talent-match-upload-api`, `/ecs/talent-match-indexer`, `/ecs/talent-match-caddy`, `/ecs/talent-match-qdrant`. Retention
**1 month**. (The `/ecs/` prefix is kept on purpose, so the ECS appendix can reuse
the same groups.)

### CLI
```bash
for r in chat upload-api indexer caddy qdrant; do
  aws logs create-log-group --log-group-name /ecs/talent-match-$r
  aws logs put-retention-policy --log-group-name /ecs/talent-match-$r --retention-in-days 30
done
```

---

## Step 9b: Reserve the website address (Amplify app + password)

**What:** create the Amplify app now with a placeholder page, so you know the
website's address before you configure the API. **Why:** the API must be told
exactly which website address may call it (CORS), and that address only exists
once the app does. You'll replace the placeholder with the real Angular build
in step 14.

### Console
1. On your computer, make a folder with one file `index.html` containing
   `<h1>coming soon</h1>`, then zip it so `index.html` is at the top of the zip.
2. **AWS Amplify → Create new app → Deploy without Git** → Next.
3. App name `talent-match-ui`, branch name `main`, method **Drag and drop** →
   upload the zip → **Save and deploy**.
4. When it finishes, copy the **domain**, like `https://main.d1a2b3c4.amplifyapp.com`.
   That is your `UI_URL`. (No trailing slash.)
5. **Hosting → Access control → Manage access** → branch `main` → **Restricted:
   password required** → choose a username and password → Save.

### CLI
```bash
APP_ID=$(aws amplify create-app --name talent-match-ui --query app.appId --output text)
aws amplify create-branch --app-id $APP_ID --branch-name main

mkdir -p placeholder && echo '<h1>coming soon</h1>' > placeholder/index.html
(cd placeholder && zip -q ../placeholder.zip index.html)
read JOB_ID ZIP_URL < <(aws amplify create-deployment --app-id $APP_ID --branch-name main \
  --query '[jobId,zipUploadUrl]' --output text)
curl -s -T placeholder.zip "$ZIP_URL"
aws amplify start-deployment --app-id $APP_ID --branch-name main --job-id $JOB_ID

# Password for the site (pick your own user:password)
aws amplify update-branch --app-id $APP_ID --branch-name main --enable-basic-auth \
  --basic-auth-credentials "$(printf 'instructor:CHOOSE-A-PASSWORD' | base64)"

UI_URL=https://main.$APP_ID.amplifyapp.com
for v in APP_ID UI_URL; do save $v; done
echo $UI_URL
```
Open `$UI_URL`: the browser should ask for the username and password, then
show "coming soon".

---

## Step 10: Launch the server (EC2)

**What:** one virtual machine that will run all your containers. **Billing
starts here** (about $1.85 per day).

Choices explained:
- **AMI: Amazon Linux 2023, ARM.** The operating system. ARM matches the images
  you built in step 7.
- **Type `t4g.large`:** 2 vCPU, 8 GB. The chat and indexer containers each load
  the reranker model (about 2 GB). A `t4g.medium` (4 GB, half the price) can work
  for a light demo.
- **Metadata hop limit 2:** the server hands out its IAM role through a local
  address (169.254.169.254). A container is one network hop further away than the
  server, and the default limit of 1 silently blocks it, so you would see
  "no credentials" errors. Setting it to 2 fixes that. **Don't skip this.**
- **Elastic IP:** a fixed public address, so CloudFront's target doesn't change if
  you stop and start the server.

### Console
1. **EC2 → Key Pairs → Create key pair.** Name `tm-key`, type **ED25519**, format
   **.pem**. It downloads a file. Move it and lock it down:
   ```bash
   mkdir -p ~/.ssh && mv ~/Downloads/tm-key.pem ~/.ssh/ && chmod 400 ~/.ssh/tm-key.pem
   ```
2. **EC2 → Instances → Launch instances.**
   - Name `tm-server`.
   - Application image: **Amazon Linux 2023**, architecture **64-bit (Arm)**.
   - Instance type `t4g.large`. Key pair `tm-key`.
   - **Network settings → Edit:** VPC `tm-vpc`, subnet `tm-public-1`, **Auto-assign
     public IP: Enable**, **Select existing security group** → `tm-server`.
   - **Configure storage:** 30 GiB, type gp3.
   - **Advanced details:** IAM instance profile `tm-ec2`; Metadata version
     **V2 only (token required)**; **Metadata response hop limit: 2**.
   - Launch instance.
3. **EC2 → Elastic IPs → Allocate Elastic IP address → Allocate.** Select it →
   **Actions → Associate Elastic IP address** → instance `tm-server` → Associate.
4. Open the instance and copy **Public IPv4 address** and **Public IPv4 DNS**
   (looks like `ec2-3-4-5-6.compute-1.amazonaws.com`). Save them for the CLI
   steps later:
   ```bash
   export SERVER_IP=3.4.5.6; export SERVER_DNS=ec2-3-4-5-6.compute-1.amazonaws.com
   export INSTANCE_ID=i-0123456789abcdef0
   for v in SERVER_IP SERVER_DNS INSTANCE_ID; do save $v; done
   ```

### CLI
```bash
mkdir -p ~/.ssh
aws ec2 create-key-pair --key-name tm-key --key-type ed25519 --query KeyMaterial --output text > ~/.ssh/tm-key.pem
chmod 400 ~/.ssh/tm-key.pem

# The newest Amazon Linux 2023 image for ARM, looked up from AWS's public parameter
AMI_ID=$(aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64 \
  --query Parameter.Value --output text)

# If this fails with "Invalid IAM Instance Profile name", wait 10 seconds and run it again
INSTANCE_ID=$(aws ec2 run-instances --image-id $AMI_ID --instance-type t4g.large --key-name tm-key \
  --subnet-id $PUB1 --security-group-ids $SG_SERVER --iam-instance-profile Name=tm-ec2 \
  --metadata-options HttpTokens=required,HttpPutResponseHopLimit=2,HttpEndpoint=enabled \
  --block-device-mappings 'DeviceName=/dev/xvda,Ebs={VolumeSize=30,VolumeType=gp3}' \
  --tag-specifications 'ResourceType=instance,Tags=[{Key=Name,Value=tm-server}]' \
  --query 'Instances[0].InstanceId' --output text)
aws ec2 wait instance-running --instance-ids $INSTANCE_ID

EIP_ALLOC=$(aws ec2 allocate-address --domain vpc --query AllocationId --output text)
SERVER_IP=$(aws ec2 describe-addresses --allocation-ids $EIP_ALLOC --query 'Addresses[0].PublicIp' --output text)
aws ec2 associate-address --instance-id $INSTANCE_ID --allocation-id $EIP_ALLOC
sleep 15
SERVER_DNS=$(aws ec2 describe-instances --instance-ids $INSTANCE_ID --query 'Reservations[0].Instances[0].PublicDnsName' --output text)
echo $SERVER_IP $SERVER_DNS      # the DNS name must start with ec2- and contain your IP; if it is empty, copy it from the Console
for v in INSTANCE_ID EIP_ALLOC SERVER_IP SERVER_DNS; do save $v; done
```

### 10b. Log in and install Docker
```bash
ssh -i ~/.ssh/tm-key.pem ec2-user@$SERVER_IP      # type "yes" the first time
```
You are now in the server's terminal. Run:
```bash
sudo dnf install -y docker
sudo systemctl enable --now docker          # start Docker now and at every boot
sudo usermod -aG docker ec2-user            # lets you run docker without sudo

# Docker Compose is not in the Amazon Linux packages; install it as a Docker plugin
sudo mkdir -p /usr/local/lib/docker/cli-plugins
sudo curl -SL https://github.com/docker/compose/releases/latest/download/docker-compose-linux-aarch64 \
  -o /usr/local/lib/docker/cli-plugins/docker-compose
sudo chmod +x /usr/local/lib/docker/cli-plugins/docker-compose
exit
```
Log in again (so the group change applies) and check:
```bash
ssh -i ~/.ssh/tm-key.pem ec2-user@$SERVER_IP
docker compose version        # prints a version
```

### 10c. Check that containers can use the server's role
Still on the server:
```bash
docker run --rm amazon/aws-cli sts get-caller-identity
```
It should print an ARN that contains `assumed-role/tm-ec2`. If it says "Unable to
locate credentials", the hop limit is still 1. From your laptop run:
```bash
aws ec2 modify-instance-metadata-options --instance-id $INSTANCE_ID --http-put-response-hop-limit 2 --http-endpoint enabled
```
and try again.

---

## Step 11: Put the app files on the server

**What:** copy three files from the repo's `deploy/ec2/` folder to the server and
create its settings file. **Why:** `docker-compose.yml` says which containers to
run, `Caddyfile` configures the front door, and `refresh-env.sh` builds the
settings (including the two secrets) on the server.

The settings are in two parts: `env.base` (plain values, made on your laptop
now) and `.env` (`env.base` plus the two API keys, which the server fetches from
Secrets Manager itself).

Run on your **laptop**, from the project root:
```bash
cd ~/Desktop/Projects/talent-match-ai          # your project root

# A random secret that CloudFront will send with every request, and Caddy will insist on
export ORIGIN_VERIFY=$(openssl rand -hex 24); save ORIGIN_VERIFY

mkdir -p ~/tm-deploy
cat > ~/tm-deploy/env.base <<EOF
REG=$REG
IMAGE_TAG=v1
AWS_REGION=$REGION
AWS_S3_BUCKET=$BUCKET
AWS_S3_RESUME_PREFIX=resumes
SQS_QUEUE_URL=$QUEUE_URL
SQS_DLQ_URL=$DLQ_URL
QDRANT_URL=$QDRANT_URL
QDRANT_COLLECTION=resumes
CORS_ORIGIN=$UI_URL
ORIGIN_VERIFY=$ORIGIN_VERIFY
EOF

ssh -i ~/.ssh/tm-key.pem ec2-user@$SERVER_IP 'mkdir -p ~/tm'
scp -i ~/.ssh/tm-key.pem deploy/ec2/docker-compose.yml deploy/ec2/Caddyfile deploy/ec2/refresh-env.sh \
  ~/tm-deploy/env.base ec2-user@$SERVER_IP:tm/
ssh -i ~/.ssh/tm-key.pem ec2-user@$SERVER_IP 'cd ~/tm && ./refresh-env.sh'     # prints: .env written (13 lines)
```
`CORS_ORIGIN` must be exactly your Amplify address from step 9b, with no
trailing slash.

If you want other settings from your local `.env` (for example
`CHUNK_TARGET_TOKENS`), add the name to the service's `environment:` list in
`docker-compose.yml` and the value to `env.base`. Containers don't read your
laptop's `.env`.

---

## Step 12: Start the containers

**What:** log in to ECR from the server, pull the three images and start
everything. **Why:** this is the step that actually launches your app.

On the **server** (`ssh -i ~/.ssh/tm-key.pem ec2-user@$SERVER_IP`):
```bash
cd ~/tm
set -a; . ./.env; set +a                 # load the settings into this terminal
aws ecr get-login-password --region $AWS_REGION | docker login --username AWS --password-stdin $REG

docker compose pull                      # downloads the images (the chat image is large)
docker compose up -d                     # starts them in the background
docker compose ps                        # all five should be "running"
```
The chat container needs about a minute to start (it loads the reranker model).
Docker's own health check shows `(healthy)` in `docker compose ps` when it is
ready.

Check it from the server. Caddy should refuse a request without the secret
header and allow one with it:
```bash
curl -s -o /dev/null -w '%{http_code}\n' localhost/api/copilotkit/info                     # 403
curl -s -i -H "X-Origin-Verify: $ORIGIN_VERIFY" localhost/api/copilotkit/info | head -5    # anything except 403/502
```

Useful commands (on the server, in `~/tm`):
```bash
docker compose logs -f chat              # live output; Ctrl+C to stop watching
docker compose logs --tail 50 indexer
docker stats --no-stream                 # memory and CPU per container
free -m                                  # memory left on the server
docker compose restart chat
```
Or from your laptop, without logging in: `aws logs tail /ecs/talent-match-chat --follow`.

### Deploying a new version later
On your laptop: build and push with a new tag (step 7, for example `:v2`). Then
on the server:
```bash
cd ~/tm && sed -i 's/^IMAGE_TAG=.*/IMAGE_TAG=v2/' env.base && ./refresh-env.sh
set -a; . ./.env; set +a
aws ecr get-login-password --region $AWS_REGION | docker login --username AWS --password-stdin $REG
docker compose pull && docker compose up -d
```
The containers restart in a few seconds, so the demo blips. Do it before the
instructors arrive, not during.

---

## Step 13: Public HTTPS address for the API (CloudFront → your server)

**What:** a CloudFront distribution in front of the server. It gives you a
public `https://dxxxx.cloudfront.net` address and forwards requests to the
server on port 80. **Why:** the Angular site is on HTTPS, and browsers refuse to
let an HTTPS page call a plain-HTTP API. CloudFront provides the HTTPS for free.

Settings explained: the **origin** is your server's public DNS name (from step
10), over plain HTTP on port 80. The **custom header** `X-Origin-Verify` is the
secret from step 11; CloudFront adds it to every request and Caddy rejects any
request without it. The **response timeout** (60 s) is how long CloudFront waits
for the chat server to answer or send the next piece; the default 30 s is too
short for a slow first token. **Caching is off** because the API's answers are
never the same twice. All HTTP methods are allowed because uploads are POST and
browsers send OPTIONS checks (CORS).

### Console
**CloudFront → Distributions → Create distribution.**
1. **Origin domain:** paste your `$SERVER_DNS` (the `ec2-...amazonaws.com` name).
2. **Protocol:** **HTTP only**, HTTP port **80**.
3. **Response timeout:** **60** seconds (under additional settings).
4. **Add custom header:** name `X-Origin-Verify`, value = your `$ORIGIN_VERIFY`
   (run `echo $ORIGIN_VERIFY` to see it).
5. **Viewer protocol policy:** Redirect HTTP to HTTPS.
6. **Allowed HTTP methods:** GET, HEAD, OPTIONS, PUT, POST, PATCH, DELETE.
7. **Cache policy:** CachingDisabled. **Origin request policy:**
   AllViewerExceptHostHeader. **Compression:** off (it can hold back streamed
   chat answers).
8. Don't enable WAF for now. Create.
9. Copy the distribution's domain name (`dxxxx.cloudfront.net`). Your `API_URL` is
   `https://` plus that name. Wait until the status is **Deployed** (5 to 10
   minutes).

### CLI
```bash
# The managed IDs below are AWS's built-in policies:
#  CachingDisabled = 4135ea2d-..., AllViewerExceptHostHeader = b689b0a8-...
cat > dist-api.json <<EOF
{
 "CallerReference": "tm-api-$(date +%s)",
 "Comment": "talent-match API",
 "Enabled": true,
 "PriceClass": "PriceClass_100",
 "Origins": {"Quantity": 1, "Items": [{
   "Id": "server", "DomainName": "$SERVER_DNS",
   "CustomHeaders": {"Quantity": 1, "Items": [{"HeaderName": "X-Origin-Verify", "HeaderValue": "$ORIGIN_VERIFY"}]},
   "CustomOriginConfig": {"HTTPPort": 80, "HTTPSPort": 443, "OriginProtocolPolicy": "http-only",
     "OriginSslProtocols": {"Quantity": 1, "Items": ["TLSv1.2"]},
     "OriginReadTimeout": 60, "OriginKeepaliveTimeout": 5}}]},
 "DefaultCacheBehavior": {
   "TargetOriginId": "server", "ViewerProtocolPolicy": "redirect-to-https",
   "AllowedMethods": {"Quantity": 7, "Items": ["GET","HEAD","OPTIONS","PUT","POST","PATCH","DELETE"],
                      "CachedMethods": {"Quantity": 2, "Items": ["GET","HEAD"]}},
   "CachePolicyId": "4135ea2d-6df8-44a3-9df3-4b5a84be39ad",
   "OriginRequestPolicyId": "b689b0a8-53d0-40ab-baf2-68738e2966ac",
   "Compress": false},
 "ViewerCertificate": {"CloudFrontDefaultCertificate": true}
}
EOF
read DIST_ID CF_DOMAIN < <(aws cloudfront create-distribution --distribution-config file://dist-api.json \
  --query '[Distribution.Id,Distribution.DomainName]' --output text)
aws cloudfront wait distribution-deployed --id $DIST_ID      # 5 to 10 minutes
API_URL=https://$CF_DOMAIN
for v in DIST_ID CF_DOMAIN API_URL; do save $v; done
echo $API_URL
```

### Quick check (before the UI exists)
```bash
curl -i $API_URL/api/copilotkit/info
curl -i -X OPTIONS $API_URL/api/resumes/upload -H "Origin: $UI_URL" -H "Access-Control-Request-Method: POST"
curl -i -m 10 http://$SERVER_IP/api/copilotkit/info        # direct to the server: should time out (firewall)
```
The first should reach the chat server (any answer except 403, 502, 503 or
504). The second should include `access-control-allow-origin: <your UI_URL>`.
The third must **not** answer. If it does, the firewall is too open: check
step 2.

---

## Step 14: Point the Angular app at the API and deploy it to Amplify

**What:** your Angular app currently calls relative addresses
(`/api/copilotkit`, `/api/resumes/upload`), which only work with the local dev
proxy. On Amplify there is no proxy, so the built app needs the API's full
address. **Why:** Amplify hosts only the website, not your API.

### 14a. Change the UI code (in `../talent-match-ui`)
```bash
cd ../talent-match-ui
npx ng generate environments
```
This creates `src/environments/environment.ts` (used by production builds) and
`environment.development.ts` (used by `ng serve`). Edit them:

```ts
// src/environments/environment.ts  (production build: the CloudFront address)
export const environment = { apiBase: 'https://dxxxx.cloudfront.net' };

// src/environments/environment.development.ts  (ng serve: keep using the dev proxy)
export const environment = { apiBase: '' };
```
Then use it in the two places that call the API:

```ts
// src/app/app.config.ts
import { environment } from '../environments/environment';
...
provideCopilotKit({ runtimeUrl: `${environment.apiBase}/api/copilotkit`, ... })

// src/app/resumes/resume-upload.service.ts
import { environment } from '../../environments/environment';
...
.post<UploadedResume>(`${environment.apiBase}/api/resumes/upload`, body, { ... })
```
Local development keeps working: `apiBase` is empty, so the paths stay relative
and `proxy.conf.json` handles them.

### 14b. Build
```bash
npm run build          # output: dist/talent-match-ui/browser
```

### 14c. Deploy to Amplify

**Console:** zip the **contents** of `dist/talent-match-ui/browser` (so
`index.html` is at the top of the zip). **Amplify → your app → Hosting →
Deployments → Deploy updates** (or "Drag and drop" for the branch) → upload.

**CLI:**
```bash
cd dist/talent-match-ui/browser && zip -qr ../../ui.zip . && cd ../../..
read JOB_ID ZIP_URL < <(aws amplify create-deployment --app-id $APP_ID --branch-name main \
  --query '[jobId,zipUploadUrl]' --output text)
curl -s -T dist/ui.zip "$ZIP_URL"
aws amplify start-deployment --app-id $APP_ID --branch-name main --job-id $JOB_ID
```
If your app has several pages (Angular routes) and a refresh on one gives a
404, add a rewrite rule: **Amplify → Hosting → Rewrites and redirects**, source
`</^[^.]+$|\.(?!(css|gif|ico|jpg|js|png|txt|svg|woff|woff2|ttf|map|json)$)([^.]+$)/>`,
target `/index.html`, type **200 (Rewrite)**.

To update later, repeat 14b and 14c.

---

## Step 15: Check that it works

1. Open `$UI_URL` in a browser. Enter the Amplify username and password.
2. Upload a resume (use a fake one) in the app. Then watch it get indexed:
   ```bash
   aws logs tail /ecs/talent-match-indexer --follow
   ```
3. Check that Qdrant has the points. On the server:
   ```bash
   cd ~/tm && set -a; . ./.env; set +a
   docker run --rm --network talent-match_default curlimages/curl -s \
     -H "api-key: $QDRANT_API_KEY" http://qdrant:6333/collections/resumes
   ```
   `points_count` should be greater than 0.
4. Ask a question about the resume in the chat. The answer should stream in.
5. **Test the dead-letter queue:** upload a corrupt file (rename a text file to
   `.docx`). After about three tries, **SQS → resume-uploaded-dlq → Send and
   receive messages → Poll for messages** should show it.
6. If the indexer log complains about BM25 or sparse vectors, tell me the exact
   error (the server runs Qdrant `v1.20.3`, which supports `qdrant/bm25`).

Command-line check:
```bash
curl -F "resume=@/path/to/resume.pdf" $API_URL/api/resumes/upload    # expect "indexing": "queued"
```

### If something is wrong
| Symptom | Likely cause |
|---|---|
| Browser console: "blocked by CORS policy" | `CORS_ORIGIN` in `env.base` doesn't exactly match `$UI_URL` (no trailing slash). Fix it on the server, then `./refresh-env.sh` and `docker compose up -d`. |
| CloudFront returns **403 "forbidden"** | The `X-Origin-Verify` header on the CloudFront origin doesn't match `ORIGIN_VERIFY` in `env.base`. |
| CloudFront returns **504** | The security group doesn't allow CloudFront on port 80 (step 2), or the server is stopped, or its public DNS name changed (use the Elastic IP's current name). |
| CloudFront returns **502 or 503** | The containers are starting or crashed. On the server: `docker compose ps`, then `docker compose logs chat`. |
| The page still shows "coming soon" | The Amplify deployment hasn't finished, or you uploaded the zip with an extra folder level. |
| UI loads but calls go to the wrong address | You built before editing `environment.ts`. Rebuild and redeploy. |
| `ssh` times out | Your home IP changed. Update the port 22 rule: `aws ec2 authorize-security-group-ingress --group-id $SG_SERVER --protocol tcp --port 22 --cidr $(curl -s https://checkip.amazonaws.com)/32`. |
| `docker compose pull` says "no basic auth credentials" | The ECR login expired (it lasts 12 hours). Run the `aws ecr get-login-password ...` line from step 12 again. |
| `no matching manifest for linux/arm64` | An image was built for the wrong platform. Rebuild with `--platform linux/arm64` (step 7). |
| Logs say "Unable to locate credentials" / "Could not load credentials" | The metadata hop limit is still 1 (step 10c), or the instance has no `tm-ec2` profile. |
| A container restarts again and again, or `docker stats` shows memory near the limit | Out of memory. Use a bigger instance: stop it, change the type (Console: Actions → Instance settings → Change instance type), start it. |
| Upload works but nothing is indexed | Read `docker compose logs indexer`. Usually a missing permission in `tm-ec2`'s policy or a wrong `SQS_QUEUE_URL`. |
| `RulesPerSecurityGroupLimitExceeded` when adding a rule | CloudFront's address list counts as about 55 rules, and a group allows 60. Put the SSH rule in a second security group and attach both to the instance. |

---

## Step 16: Alarms

**Why:** a failed resume sits quietly in the DLQ unless something tells you.

### Console
**CloudWatch → Alarms → Create alarm → Select metric → SQS → Queue Metrics →**
`resume-uploaded-dlq` → **ApproximateNumberOfMessagesVisible**. Statistic
Maximum, period 1 minute, condition **Greater than 0**. Create a new SNS topic
with your email as the notification, and confirm the email AWS sends you.

### CLI
```bash
TOPIC_ARN=$(aws sns create-topic --name tm-alerts --query TopicArn --output text)
aws sns subscribe --topic-arn $TOPIC_ARN --protocol email --notification-endpoint you@example.com
aws cloudwatch put-metric-alarm --alarm-name tm-dlq-not-empty \
  --namespace AWS/SQS --metric-name ApproximateNumberOfMessagesVisible \
  --dimensions Name=QueueName,Value=resume-uploaded-dlq \
  --statistic Maximum --period 60 --evaluation-periods 1 --threshold 0 \
  --comparison-operator GreaterThanThreshold --alarm-actions $TOPIC_ARN
```

---

## Stopping and tearing down

**To pause cheaply:** stop the instance (see the cost section). The containers
restart by themselves when you start it again.

**To delete everything** (order matters: a resource can't be deleted while
something still uses it):
```bash
# 1. The public front doors. A CloudFront distribution must be disabled first.
ETAG=$(aws cloudfront get-distribution-config --id $DIST_ID --query ETag --output text)
aws cloudfront get-distribution-config --id $DIST_ID --query DistributionConfig \
  | python3 -c 'import json,sys; c=json.load(sys.stdin); c["Enabled"]=False; print(json.dumps(c))' > dist-off.json
aws cloudfront update-distribution --id $DIST_ID --if-match $ETAG --distribution-config file://dist-off.json
aws cloudfront wait distribution-deployed --id $DIST_ID
ETAG=$(aws cloudfront get-distribution --id $DIST_ID --query ETag --output text)
aws cloudfront delete-distribution --id $DIST_ID --if-match $ETAG
aws amplify delete-app --app-id $APP_ID

# 2. The server
aws ec2 terminate-instances --instance-ids $INSTANCE_ID
aws ec2 wait instance-terminated --instance-ids $INSTANCE_ID
aws ec2 release-address --allocation-id $EIP_ALLOC        # an unattached Elastic IP keeps billing
aws ec2 delete-key-pair --key-name tm-key; rm -f ~/.ssh/tm-key.pem

# 3. Network: delete the security group, subnets, route tables, internet gateway
#    and the VPC (Console: VPC → select tm-vpc → Actions → Delete VPC removes
#    most of these in one go).

# 4. Data and config
aws s3 rb s3://$BUCKET --force
aws sqs delete-queue --queue-url $QUEUE_URL; aws sqs delete-queue --queue-url $DLQ_URL
for r in chat upload-api indexer; do aws ecr delete-repository --repository-name talent-match-$r --force; done
aws secretsmanager delete-secret --secret-id talent-match/openai-api-key --force-delete-without-recovery
aws secretsmanager delete-secret --secret-id talent-match/qdrant-api-key --force-delete-without-recovery
for r in chat upload-api indexer caddy qdrant; do aws logs delete-log-group --log-group-name /ecs/talent-match-$r; done

# 5. The server's IAM role
aws iam remove-role-from-instance-profile --instance-profile-name tm-ec2 --role-name tm-ec2
aws iam delete-instance-profile --instance-profile-name tm-ec2
aws iam delete-role-policy --role-name tm-ec2 --policy-name server-access
aws iam detach-role-policy --role-name tm-ec2 --policy-arn arn:aws:iam::aws:policy/AmazonEC2ContainerRegistryReadOnly
aws iam delete-role --role-name tm-ec2
```
Finally, check **Billing → Bills** a day later to confirm nothing is still
charging, and remember that terminating the server deletes Qdrant's data with it (take
an EBS snapshot first if you want to keep it).
Revoke or delete your OpenAI key if you made it just for this demo.

---

## Appendix: moving to ECS Fargate later

Do this only after the EC2 version works and you want what ECS adds: a load
balancer, per-service permissions, rolling deployments and automatic restarts.
**Nothing in the app changes.** Your images, S3 bucket, queues, secrets,
log groups, Amplify site and VPC (including the private subnets from step 1)
are reused as they are. **One exception: Qdrant.** In this runbook it runs on the
EC2 server, which the ECS version no longer has. Before moving, pick one: Qdrant
Cloud (set `QDRANT_URL` and the API key in the task definitions), or a small
Qdrant task or instance of your own. Then run `npm run reindex` to rebuild the
data from S3.

| EC2 version (main steps) | ECS version (this appendix) |
|---|---|
| Step 2: one security group `tm-server` | A1: two groups, `tm-alb` and `tm-app` |
| Step 8: one instance role | A2: four roles, one per service |
| Steps 10 to 12: server, Docker, Compose, Caddy | A3: cluster and task definitions, A4: internal load balancer, A5: services |
| Step 13: CloudFront to the server | A6: CloudFront to a private load balancer (VPC origin) |

**Switch-over without downtime:** do A1 to A6 while the EC2 version is still up.
A6 creates a *second* CloudFront distribution with a new `API_URL`. Test that
address with the curl checks, then change `apiBase` in the Angular
`environment.ts` to the new address and redeploy the UI (step 14). CORS needs no
change, because the website address is the same. When everything works, delete
the EC2 version: the old distribution, the instance, the Elastic IP, the
`tm-server` group and the `tm-ec2` role (the commands are in the teardown
section above).

The ECS version costs about **$3.30 per day** (load balancer, three Fargate
tasks and their public IPs). Notes for A3 to A6: the three task definitions use the same
images and settings as the compose file; the services run in the public subnets
with a public IP so they need no NAT gateway; keep the chat service at 1 task.

Variables saved by the CloudFront step (`DIST_ID`, `API_URL`, `CF_DOMAIN`) are
overwritten when you run A6, which is what you want for the later steps. Keep
the old values in a note if you need them for deleting the old distribution.

---

### A1. Security groups (ECS version)

**What:** two firewalls: one for the load balancer, one for your containers.
**Why:** each layer only accepts traffic from the layer before it.

| SG | Allows inbound |
|---|---|
| `tm-alb` | nothing yet. Step A6 allows CloudFront's private link, and nothing else. |
| `tm-app` | TCP 8200 and 8300 from `tm-alb` |

New security groups allow all outbound traffic by default. Leave that: tasks
need to reach OpenAI, Qdrant, S3 and SQS.

#### Console
**EC2 → Security Groups → Create security group**, twice, VPC = `tm-vpc`:
1. `tm-alb`: no inbound rules.
2. `tm-app`: inbound rules: **Custom TCP** port `8200`, source `tm-alb`; and
   **Custom TCP** port `8300`, source `tm-alb`.

#### CLI
```bash
SG_ALB=$(aws ec2 create-security-group --group-name tm-alb --description "Internal ALB" --vpc-id $VPC_ID --query GroupId --output text)
SG_APP=$(aws ec2 create-security-group --group-name tm-app --description "ECS tasks" --vpc-id $VPC_ID --query GroupId --output text)

aws ec2 authorize-security-group-ingress --group-id $SG_APP --protocol tcp --port 8200 --source-group $SG_ALB
aws ec2 authorize-security-group-ingress --group-id $SG_APP --protocol tcp --port 8300 --source-group $SG_ALB
for v in SG_ALB SG_APP; do save $v; done
```

---

### A2. IAM roles (one per service)

**What:** ECS uses two kinds of role.
- The **execution role** belongs to ECS itself: it pulls images, writes logs
  and reads your secrets to inject them.
- The **task role** belongs to your code: it decides what the app can call. We
  give each service only what it needs (least privilege), so no AWS access keys
  are ever needed.

| Role | Used by | Allowed |
|---|---|---|
| `tm-execution` | all three tasks | pull images and write logs (AWS-managed policy); read the 2 secrets |
| `tm-task-chat` | chat | nothing |
| `tm-task-upload` | upload-api | `s3:PutObject` on `resumes/*`; `sqs:SendMessage` on the queue |
| `tm-task-indexer` | indexer | `s3:GetObject` on `resumes/*`; receive and delete on the queue; send to the DLQ |

#### Console
For each role: **IAM → Roles → Create role → AWS service** → use case
**Elastic Container Service** → **Elastic Container Service Task** → Next.
- `tm-execution`: attach `AmazonECSTaskExecutionRolePolicy`. Name it. Then open
  the role → **Add permissions → Create inline policy → JSON** and paste the
  "secrets" policy below.
- `tm-task-chat`: attach nothing; name it.
- `tm-task-upload` and `tm-task-indexer`: attach nothing at creation, then add
  an inline policy (JSON tab) using the policies below.

#### CLI
```bash
cat > trust-ecs.json <<'EOF'
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ecs-tasks.amazonaws.com"},"Action":"sts:AssumeRole"}]}
EOF

for role in tm-execution tm-task-chat tm-task-upload tm-task-indexer; do
  aws iam create-role --role-name $role --assume-role-policy-document file://trust-ecs.json
done
aws iam attach-role-policy --role-name tm-execution \
  --policy-arn arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy

cat > p-secrets.json <<EOF
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":"secretsmanager:GetSecretValue",
 "Resource":["$OPENAI_SECRET_ARN","$QDRANT_SECRET_ARN"]}]}
EOF
cat > p-upload.json <<EOF
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":"s3:PutObject","Resource":"arn:aws:s3:::$BUCKET/resumes/*"},
 {"Effect":"Allow","Action":"sqs:SendMessage","Resource":"$QUEUE_ARN"}]}
EOF
cat > p-indexer.json <<EOF
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":"s3:GetObject","Resource":"arn:aws:s3:::$BUCKET/resumes/*"},
 {"Effect":"Allow","Action":["sqs:ReceiveMessage","sqs:DeleteMessage","sqs:ChangeMessageVisibility","sqs:GetQueueAttributes"],"Resource":"$QUEUE_ARN"},
 {"Effect":"Allow","Action":"sqs:SendMessage","Resource":"$DLQ_ARN"}]}
EOF
aws iam put-role-policy --role-name tm-execution     --policy-name read-secrets  --policy-document file://p-secrets.json
aws iam put-role-policy --role-name tm-task-upload   --policy-name upload-access --policy-document file://p-upload.json
aws iam put-role-policy --role-name tm-task-indexer  --policy-name indexer-access --policy-document file://p-indexer.json
```
If the upload folder prefix in your `.env` isn't `resumes`, change `resumes/*`
in the two S3 policies to match `AWS_S3_RESUME_PREFIX`.

---

### A3. ECS cluster and task definitions

**What:** a cluster is a logical group. Each task definition describes one
container. **Why:** this is where you say which image to run, how much CPU and
memory it gets, which role it uses and which settings it receives.

#### Console
1. **ECS → Clusters → Create cluster.** Name `talent-match`. Infrastructure:
   **AWS Fargate (serverless)** only. Create.
2. **ECS → Task definitions → Create new task definition → Create new task
   definition with JSON.** Paste the JSON from the CLI section below (after
   replacing the placeholders with your values), then Create. Do this for all
   three. (The form-based option works too: the fields below match it.)

#### CLI
```bash
aws ecs create-cluster --cluster-name talent-match
```

Write the three task definitions. The `$VARIABLES` expand from your shell.

**Chat**
```bash
cat > td-chat.json <<EOF
{
 "family": "tm-chat", "networkMode": "awsvpc", "requiresCompatibilities": ["FARGATE"],
 "cpu": "1024", "memory": "2048",
 "runtimePlatform": {"cpuArchitecture": "ARM64", "operatingSystemFamily": "LINUX"},
 "executionRoleArn": "arn:aws:iam::$ACCOUNT_ID:role/tm-execution",
 "taskRoleArn": "arn:aws:iam::$ACCOUNT_ID:role/tm-task-chat",
 "containerDefinitions": [{
  "name": "chat", "image": "$REG/talent-match-chat:v1", "essential": true, "stopTimeout": 30,
  "portMappings": [{"containerPort": 8200, "protocol": "tcp"}],
  "environment": [
   {"name": "PORT", "value": "8200"},
   {"name": "QDRANT_URL", "value": "$QDRANT_URL"},
   {"name": "CORS_ORIGIN", "value": "$UI_URL"}],
  "secrets": [
   {"name": "OPENAI_API_KEY", "valueFrom": "$OPENAI_SECRET_ARN"},
   {"name": "QDRANT_API_KEY", "valueFrom": "$QDRANT_SECRET_ARN"}],
  "logConfiguration": {"logDriver": "awslogs", "options": {
   "awslogs-group": "/ecs/talent-match-chat", "awslogs-region": "$REGION", "awslogs-stream-prefix": "chat"}}
 }]
}
EOF
aws ecs register-task-definition --cli-input-json file://td-chat.json
```

**Upload API**
```bash
cat > td-upload.json <<EOF
{
 "family": "tm-upload-api", "networkMode": "awsvpc", "requiresCompatibilities": ["FARGATE"],
 "cpu": "512", "memory": "1024",
 "runtimePlatform": {"cpuArchitecture": "ARM64", "operatingSystemFamily": "LINUX"},
 "executionRoleArn": "arn:aws:iam::$ACCOUNT_ID:role/tm-execution",
 "taskRoleArn": "arn:aws:iam::$ACCOUNT_ID:role/tm-task-upload",
 "containerDefinitions": [{
  "name": "upload-api", "image": "$REG/talent-match-upload-api:v1", "essential": true, "stopTimeout": 30,
  "portMappings": [{"containerPort": 8300, "protocol": "tcp"}],
  "environment": [
   {"name": "PORT", "value": "8300"},
   {"name": "AWS_REGION", "value": "$REGION"},
   {"name": "AWS_S3_BUCKET", "value": "$BUCKET"},
   {"name": "AWS_S3_RESUME_PREFIX", "value": "resumes"},
   {"name": "SQS_QUEUE_URL", "value": "$QUEUE_URL"},
   {"name": "CORS_ORIGIN", "value": "$UI_URL"}],
  "logConfiguration": {"logDriver": "awslogs", "options": {
   "awslogs-group": "/ecs/talent-match-upload-api", "awslogs-region": "$REGION", "awslogs-stream-prefix": "upload-api"}}
 }]
}
EOF
aws ecs register-task-definition --cli-input-json file://td-upload.json
```

**Indexer** (no port: it only pulls work from the queue)
```bash
cat > td-indexer.json <<EOF
{
 "family": "tm-indexer", "networkMode": "awsvpc", "requiresCompatibilities": ["FARGATE"],
 "cpu": "1024", "memory": "2048",
 "runtimePlatform": {"cpuArchitecture": "ARM64", "operatingSystemFamily": "LINUX"},
 "executionRoleArn": "arn:aws:iam::$ACCOUNT_ID:role/tm-execution",
 "taskRoleArn": "arn:aws:iam::$ACCOUNT_ID:role/tm-task-indexer",
 "containerDefinitions": [{
  "name": "indexer", "image": "$REG/talent-match-indexer:v1", "essential": true, "stopTimeout": 60,
  "environment": [
   {"name": "AWS_REGION", "value": "$REGION"},
   {"name": "QDRANT_URL", "value": "$QDRANT_URL"},
   {"name": "QDRANT_COLLECTION", "value": "resumes"},
   {"name": "SQS_QUEUE_URL", "value": "$QUEUE_URL"},
   {"name": "SQS_DLQ_URL", "value": "$DLQ_URL"}],
  "secrets": [
   {"name": "OPENAI_API_KEY", "valueFrom": "$OPENAI_SECRET_ARN"},
   {"name": "QDRANT_API_KEY", "valueFrom": "$QDRANT_SECRET_ARN"}],
  "logConfiguration": {"logDriver": "awslogs", "options": {
   "awslogs-group": "/ecs/talent-match-indexer", "awslogs-region": "$REGION", "awslogs-stream-prefix": "indexer"}}
 }]
}
EOF
aws ecs register-task-definition --cli-input-json file://td-indexer.json
```
Things to know:
- `awsvpc` gives each task its own network interface, so security groups apply
  per task. Fargate requires it.
- `stopTimeout` is how long ECS waits after SIGTERM before killing the task.
  Chat uses it to let running answers finish.
- `CORS_ORIGIN` is the Amplify address from step 9b. The API will only answer
  browsers on that site. It must match exactly: no trailing slash.
- If you set other variables in `.env` (for example `CHUNK_TARGET_TOKENS`),
  add them to `environment` as well. Containers don't read your `.env`.

---

### A4. Internal load balancer

**What:** one address in front of both APIs. It sends `/api/copilotkit*` to
chat and `/api/resumes*` to upload-api, and removes unhealthy tasks from
rotation. **Why internal:** it has only private addresses, so it is reachable
only from inside the VPC.

Create the target groups first, then the load balancer, then the routing rules.
The load balancer's security group `tm-alb` has no inbound rules yet; step A6
opens it to CloudFront's private link only.

#### Console
1. **EC2 → Target Groups → Create target group.** Target type **IP addresses**.
   Name `tm-chat`, protocol HTTP, port `8200`, VPC `tm`. **Health check path
   `/healthz`.** Next, then **Create target group** without registering targets
   (ECS does that). Repeat as `tm-upload`, port `8300`, same health path.
2. Open `tm-chat → Attributes → Edit →` **Stickiness: turn on**, type
   **Load balancer generated cookie**, duration **1 day**. (The chat server
   keeps conversation state in memory, so a user must keep hitting the same
   task.)
3. **EC2 → Load Balancers → Create → Application Load Balancer.** Name
   `tm-alb`. **Scheme: Internal.** VPC `tm`. Mappings: both AZs, pick the
   **private** subnets. Security group: `tm-alb` only (remove the default).
   Listener HTTP `80`, default action: forward to `tm-chat` for now. Create.
4. Open the load balancer → **Attributes → Edit → Idle timeout: 300 seconds.**
   (Streamed chat answers would otherwise be cut off at 60 s.)
5. Open the **Listeners** tab → listener `HTTP:80` → **Rules**:
   - Edit the default action to **Return fixed response**: 404, text/plain.
   - **Add rule:** if **Path** is `/api/copilotkit*` → **Forward** to `tm-chat`,
     priority 10.
   - **Add rule:** if **Path** is `/api/resumes*` → **Forward** to `tm-upload`,
     priority 20.
6. Copy the load balancer's **DNS name**.

#### CLI
```bash
ALB_ARN=$(aws elbv2 create-load-balancer --name tm-alb --scheme internal --type application \
  --subnets $PRIV1 $PRIV2 --security-groups $SG_ALB --query 'LoadBalancers[0].LoadBalancerArn' --output text)
aws elbv2 modify-load-balancer-attributes --load-balancer-arn $ALB_ARN \
  --attributes Key=idle_timeout.timeout_seconds,Value=300

TG_CHAT=$(aws elbv2 create-target-group --name tm-chat --protocol HTTP --port 8200 --vpc-id $VPC_ID \
  --target-type ip --health-check-path /healthz --query 'TargetGroups[0].TargetGroupArn' --output text)
TG_UPLOAD=$(aws elbv2 create-target-group --name tm-upload --protocol HTTP --port 8300 --vpc-id $VPC_ID \
  --target-type ip --health-check-path /healthz --query 'TargetGroups[0].TargetGroupArn' --output text)
aws elbv2 modify-target-group-attributes --target-group-arn $TG_CHAT --attributes \
  Key=stickiness.enabled,Value=true Key=stickiness.type,Value=lb_cookie Key=stickiness.lb_cookie.duration_seconds,Value=86400

LISTENER_ARN=$(aws elbv2 create-listener --load-balancer-arn $ALB_ARN --protocol HTTP --port 80 \
  --default-actions '[{"Type":"fixed-response","FixedResponseConfig":{"StatusCode":"404","ContentType":"text/plain","MessageBody":"not found"}}]' \
  --query 'Listeners[0].ListenerArn' --output text)
aws elbv2 create-rule --listener-arn $LISTENER_ARN --priority 10 \
  --conditions '[{"Field":"path-pattern","Values":["/api/copilotkit*"]}]' --actions Type=forward,TargetGroupArn=$TG_CHAT
aws elbv2 create-rule --listener-arn $LISTENER_ARN --priority 20 \
  --conditions '[{"Field":"path-pattern","Values":["/api/resumes*"]}]' --actions Type=forward,TargetGroupArn=$TG_UPLOAD

ALB_DNS=$(aws elbv2 describe-load-balancers --load-balancer-arns $ALB_ARN --query 'LoadBalancers[0].DNSName' --output text)
for v in ALB_ARN TG_CHAT TG_UPLOAD LISTENER_ARN ALB_DNS; do save $v; done
```

---

### A5. ECS services (this starts your containers)

**What:** a service keeps the desired number of tasks running and registers
them with the load balancer. **Why:** this is the step that actually launches
your app. The containers go in the **public** subnets with a public IP, which
they use only for outgoing calls: the firewall `tm-app` lets in nothing but the
load balancer.

#### Console
**ECS → Clusters → `talent-match` → Services → Create.** For each service:
1. Compute options: **Launch type → FARGATE**.
2. Application type **Service**. Task definition: family `tm-chat`, latest
   revision. Service name `chat`. Desired tasks **1**.
3. **Networking:** VPC `tm`; subnets: the two **public** ones only; security
   group `tm-app` (remove default); **Public IP: turned on.** (Without it, the
   task can't reach OpenAI, ECR or Secrets Manager and won't start.)
4. **Load balancing:** Application Load Balancer → **Use an existing load
   balancer** → `tm-alb` → container `chat 8200` → existing listener
   `HTTP:80` → existing target group `tm-chat`. Health check grace period
   **90** seconds (the model loads at startup, so early health checks would
   fail and ECS would restart the task).
5. Expand **Deployment options** and keep the **circuit breaker with rollback**
   on. Create.
6. Repeat for `upload-api` (task def `tm-upload-api`, container port `8300`,
   target group `tm-upload`, grace period 60) and for `indexer` (task def
   `tm-indexer`, **no load balancer**).

#### CLI
```bash
NETCFG="awsvpcConfiguration={subnets=[$PUB1,$PUB2],securityGroups=[$SG_APP],assignPublicIp=ENABLED}"

aws ecs create-service --cluster talent-match --service-name chat --task-definition tm-chat \
  --desired-count 1 --launch-type FARGATE --network-configuration "$NETCFG" \
  --load-balancers targetGroupArn=$TG_CHAT,containerName=chat,containerPort=8200 \
  --health-check-grace-period-seconds 90 --deployment-circuit-breaker enable=true,rollback=true

aws ecs create-service --cluster talent-match --service-name upload-api --task-definition tm-upload-api \
  --desired-count 1 --launch-type FARGATE --network-configuration "$NETCFG" \
  --load-balancers targetGroupArn=$TG_UPLOAD,containerName=upload-api,containerPort=8300 \
  --health-check-grace-period-seconds 60 --deployment-circuit-breaker enable=true,rollback=true

aws ecs create-service --cluster talent-match --service-name indexer --task-definition tm-indexer \
  --desired-count 1 --launch-type FARGATE --network-configuration "$NETCFG" \
  --deployment-circuit-breaker enable=true,rollback=true

aws ecs wait services-stable --cluster talent-match --services chat upload-api indexer   # a few minutes
```
Keep chat at **1 task**. More than one needs the sticky-session behavior
verified first.

**Watch it start:** Console → the service → **Tasks** and **Logs** tabs, or
```bash
aws logs tail /ecs/talent-match-chat --follow
```

---

### A6. Public HTTPS address for the API (CloudFront → private ALB)

**What:** a CloudFront distribution with a **VPC origin**. CloudFront gives you
a public `https://dxxxx.cloudfront.net` address and forwards requests to your
*internal* load balancer over a private link. **Why:** instructors' browsers
need to reach the API, but the load balancer has no public address. CloudFront
is the one public door, and it provides HTTPS for free.

Settings explained: the **response timeout** (60 s) is how long CloudFront
waits for the chat server to answer or send the next piece; the default 30 s is
too short for a slow first token. **Caching is off** because the API's answers
are never the same twice. All HTTP methods are allowed because uploads are
POST and browsers send OPTIONS checks (CORS).

#### Console
1. **CloudFront → VPC origins → Create VPC origin.** Name `tm-alb`, origin
   resource: choose `tm-alb`. Protocol **HTTP only**, port 80. Create. Wait
   until the status is **Deployed** (5 to 10 minutes). CloudFront now creates a
   security group named `CloudFront-VPCOrigins-Service-SG` in your VPC.
2. **EC2 → Security Groups → `tm-alb` → Edit inbound rules → Add rule:** type
   **HTTP**, source = the `CloudFront-VPCOrigins-Service-SG` group. Save.
   (Without this, you'd get 504 errors.)
3. **CloudFront → Distributions → Create distribution.**
   - Origin: pick the **VPC origin** `tm-alb`. Set the response (read) timeout
     to **60** seconds.
   - Viewer protocol policy: **Redirect HTTP to HTTPS**.
   - Allowed HTTP methods: **GET, HEAD, OPTIONS, PUT, POST, PATCH, DELETE**.
   - Cache policy: **CachingDisabled**. Origin request policy:
     **AllViewerExceptHostHeader**.
   - Compression: **off** (compression can hold back streamed chat answers).
   - Don't enable WAF for now. Create.
4. Copy the distribution's domain name (`dxxxx.cloudfront.net`). Your
   `API_URL` is `https://` plus that name. Wait until the status is
   **Deployed**.

#### CLI
```bash
cat > vpc-origin.json <<EOF
{"Name":"tm-alb","Arn":"$ALB_ARN","HTTPPort":80,"HTTPSPort":443,"OriginProtocolPolicy":"http-only",
 "OriginSslProtocols":{"Quantity":1,"Items":["TLSv1.2"]}}
EOF
VO_ID=$(aws cloudfront create-vpc-origin --vpc-origin-endpoint-config file://vpc-origin.json \
  --query VpcOrigin.Id --output text)
until [ "$(aws cloudfront get-vpc-origin --id $VO_ID --query VpcOrigin.Status --output text)" = "Deployed" ]; do
  echo "waiting for VPC origin..."; sleep 30; done

# Let CloudFront's private link reach the load balancer (and nothing else)
SG_CF=$(aws ec2 describe-security-groups \
  --filters Name=group-name,Values=CloudFront-VPCOrigins-Service-SG Name=vpc-id,Values=$VPC_ID \
  --query 'SecurityGroups[0].GroupId' --output text)
aws ec2 authorize-security-group-ingress --group-id $SG_ALB --protocol tcp --port 80 --source-group $SG_CF

# The managed IDs below are AWS's built-in policies:
#  CachingDisabled = 4135ea2d-..., AllViewerExceptHostHeader = b689b0a8-...
cat > dist-api.json <<EOF
{
 "CallerReference": "tm-api-$(date +%s)",
 "Comment": "talent-match API",
 "Enabled": true,
 "PriceClass": "PriceClass_100",
 "Origins": {"Quantity": 1, "Items": [{
   "Id": "alb", "DomainName": "$ALB_DNS",
   "VpcOriginConfig": {"VpcOriginId": "$VO_ID", "OriginReadTimeout": 60, "OriginKeepaliveTimeout": 5}}]},
 "DefaultCacheBehavior": {
   "TargetOriginId": "alb", "ViewerProtocolPolicy": "redirect-to-https",
   "AllowedMethods": {"Quantity": 7, "Items": ["GET","HEAD","OPTIONS","PUT","POST","PATCH","DELETE"],
                      "CachedMethods": {"Quantity": 2, "Items": ["GET","HEAD"]}},
   "CachePolicyId": "4135ea2d-6df8-44a3-9df3-4b5a84be39ad",
   "OriginRequestPolicyId": "b689b0a8-53d0-40ab-baf2-68738e2966ac",
   "Compress": false},
 "ViewerCertificate": {"CloudFrontDefaultCertificate": true}
}
EOF
read DIST_ID CF_DOMAIN < <(aws cloudfront create-distribution --distribution-config file://dist-api.json \
  --query '[Distribution.Id,Distribution.DomainName]' --output text)
aws cloudfront wait distribution-deployed --id $DIST_ID      # 5 to 10 minutes
API_URL=https://$CF_DOMAIN
for v in VO_ID SG_CF DIST_ID CF_DOMAIN API_URL; do save $v; done
echo $API_URL
```

#### Quick check (before the UI exists)
```bash
curl -i $API_URL/api/copilotkit/info
curl -i -X OPTIONS $API_URL/api/resumes/upload -H "Origin: $UI_URL" -H "Access-Control-Request-Method: POST"
```
The first should reach the chat server (any answer except 502, 503 or 504).
The second should include `access-control-allow-origin: <your UI_URL>`.
If you see 504, item 2 of the Console list above (the security group rule) is the usual cause.

---

### A7. If something is wrong (ECS version)
| Symptom | Likely cause |
|---|---|
| Browser console: "blocked by CORS policy" | `CORS_ORIGIN` doesn't exactly match `$UI_URL` (no trailing slash). Fix it in the task definitions (A3), register again, and update the services to use the new revision. |
| CloudFront returns **504** | The `tm-alb` security group doesn't allow `CloudFront-VPCOrigins-Service-SG` on port 80 (A6), or the tasks are unhealthy. |
| CloudFront returns **502 or 503** | The tasks are starting or restarting. Check the log groups. |
| Task stays **PENDING** or stops with `CannotPullContainerError` | The service has **Public IP** turned off, or its subnets are the private ones (they have no route to the internet), or the image tag doesn't exist in ECR. |
| Stops with `ResourceInitializationError ... secretsmanager` | `tm-execution` can't read the secrets, or the secret ARN in the task definition is wrong. |
| Target group shows **unhealthy** | The security group `tm-app` doesn't allow the port from `tm-alb`, or the container crashes: read its log group. |
| Upload works but nothing is indexed | The indexer can't read the queue or the bucket: check the log and `tm-task-indexer`'s policy. |
| A second browser tab loses its chat thread | Keep the chat service at 1 task. Browsers on another site don't keep the load balancer's stickiness cookie. |

### A8. Tearing down the ECS version
```bash
# The CloudFront distribution and VPC origin
ETAG=$(aws cloudfront get-distribution-config --id $DIST_ID --query ETag --output text)
aws cloudfront get-distribution-config --id $DIST_ID --query DistributionConfig \
  | python3 -c 'import json,sys; c=json.load(sys.stdin); c["Enabled"]=False; print(json.dumps(c))' > dist-off.json
aws cloudfront update-distribution --id $DIST_ID --if-match $ETAG --distribution-config file://dist-off.json
aws cloudfront wait distribution-deployed --id $DIST_ID
ETAG=$(aws cloudfront get-distribution --id $DIST_ID --query ETag --output text)
aws cloudfront delete-distribution --id $DIST_ID --if-match $ETAG
VO_ETAG=$(aws cloudfront get-vpc-origin --id $VO_ID --query ETag --output text)
aws cloudfront delete-vpc-origin --id $VO_ID --if-match $VO_ETAG

# Services and cluster
for s in chat upload-api indexer; do aws ecs update-service --cluster talent-match --service $s --desired-count 0; done
for s in chat upload-api indexer; do aws ecs delete-service --cluster talent-match --service $s --force; done
aws ecs delete-cluster --cluster talent-match

# Load balancer
aws elbv2 delete-load-balancer --load-balancer-arn $ALB_ARN
sleep 60
aws elbv2 delete-target-group --target-group-arn $TG_CHAT
aws elbv2 delete-target-group --target-group-arn $TG_UPLOAD

# The security groups tm-alb and tm-app go with the VPC (or delete them in the Console).
# IAM roles: tm-execution, tm-task-chat, tm-task-upload, tm-task-indexer
#            (Console: IAM → Roles → select → Delete)
```
Everything else (S3, SQS, ECR, secrets, logs, Amplify) is removed as in the
teardown section above.
