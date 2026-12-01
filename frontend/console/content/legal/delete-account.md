# Deleting your account

This page explains how to delete your **GharBasket** account and what happens to your data. GharBasket is run by **United Brothers Global**. The same steps apply to the Android app (from Google Play) and the web app at app.gharbasket.co.in.

## 1. Delete it in the app

If you are a customer:

1. Open GharBasket and sign in with your mobile number.
2. Customers: go to **Profile → Privacy and data → Delete my account**. Society Captains, home kitchens, riders and packers: tap **Delete my account** with your account settings, on the earnings screen (packers: the packing queue).
3. Tap **Delete account**. For your safety, we send a fresh OTP to your number first.

You are signed out on every device at once.

A partner who still has work in hand (a route on the road or published, bags held for residents, accepted tiffins, or a bag being packed) is asked to finish it first. Earnings you are owed are still paid after your account is deleted.

## 2. Ask us without the app

If you cannot use the app, write to us:

- **Email:** [info@ubglobal.in](mailto:info@ubglobal.in?subject=Delete%20my%20GharBasket%20account)
- **Subject:** Delete my GharBasket account
- **Include:** your name and the mobile number you sign in with.

Before we delete anything, we check that the request comes from the owner of that number, for example by calling it. **Never send us your OTP or UPI PIN.** We will never ask for them. We reply within 48 hours, and we delete your account in the same way as the app does.

## 3. What happens next

1. Your subscription ends. Weeks not yet past the cut-off are skipped. Boxes already paid for are still delivered.
2. Your refundable wallet balance is sent back to the UPI account or card you paid with. Any part that cannot be sent back is kept for you to claim through info@ubglobal.in.
3. We stop sending you messages.

You then have **30 days** to change your mind: sign in again and choose **Keep my account**. Your subscription stays ended, and you can restart it.

## 4. What we delete, and what we keep

After the 30 days we delete your personal data. If something is still open (an order, a reported problem, a refund in progress, or items we are keeping for you), we wait until it is settled and then delete.

| Data | What happens |
|---|---|
| Name, phone number, address, household and family details, health tags | Deleted |
| Photos, chat assistant conversations, notification records, consents | Deleted |
| Partner KYC and bank details | Deleted once your last payout is made |
| Orders and money records (wallet, ledger, payments) | **Kept** for up to 8 years after the end of the financial year they belong to, as Indian tax and accounting law can require. They stay with an account number that no longer leads to you |
| Payment messages from Razorpay | 180 days after we receive them; if your account is deleted sooner, your phone number, email and UPI ID are removed from them then |
| Database backups | Older copies are replaced over time; daily backups are deleted after 30 days |

## 5. Only some of your data?

You do not have to delete your account to remove some of your data:

- **Health tags:** withdraw health personalisation in the app, and the health tags of every member of your household are deleted at once.
- **WhatsApp messages:** turn them off in **Settings → Notifications**.
- **A copy of your data:** **Profile → Privacy and data → Download my data**.

For anything else, write to info@ubglobal.in. Our [Privacy Notice](privacy.md) has the full details, and our [Contact page](contact.md) lists our Grievance Officer.

<!-- Sources: privacy.md §3 (withdrawing consent), §6 (retention), §7 (deleting your account, incl. the web page and email route added in #662), §8 (rights); contact.md (email, 48-hour acknowledgement); M1 spec (DELETE /v1/me with a fresh OTP, 30-day grace, "Keep my account?" at sign-in, #284; purge after 30 days, each module erasing its own data, #285); in-app path: frontend/mobile/src/routes/_auth/_customer/profile.jsx (Privacy and data sheet → Delete my account; customer Profile only, partners have no in-app delete). Google Play's account deletion requirement: the page names the app or developer, lists the steps, and says which data is deleted or kept and for how long. -->
