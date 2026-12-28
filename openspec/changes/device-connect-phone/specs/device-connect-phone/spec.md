# Spec Delta

## Purpose

Lets a user connect a physical Android phone to the computer that runs their agents without a terminal, tells them what to fix when it does not work, and lets an agent ask for a phone.

## ADDED Requirements

### Requirement: Connect a phone by QR code

The Device panel SHALL offer to connect a phone, also while another device is shown. The user SHALL be able to pair over Wi-Fi by scanning a QR code with the phone. A code SHALL be good for one pairing and for at most 2 minutes. The system SHALL report success only when the phone can be used.

#### Scenario: Scan

- **WHEN** the user scans the QR code with a phone on the same network
- **THEN** the phone is paired and connected without typing anything
- **AND** the panel shows its screen

#### Scenario: The code expires

- **WHEN** 2 minutes pass without a scan
- **THEN** the dialog says the code expired and offers a new one

#### Scenario: The dialog is closed

- **WHEN** the user closes the dialog while it waits for the phone
- **THEN** the pairing is cancelled and the code no longer works

### Requirement: Connect a phone by pairing code

The user SHALL be able to pair with the six-digit code the phone shows. When the phone is found on the network, only the code SHALL be asked for; otherwise the user SHALL be able to type its address. An address that is not an IP and port of a private network MUST be refused before anything is contacted.

#### Scenario: Phone found

- **WHEN** a phone on the network shows a pairing code
- **THEN** the dialog lists it and asks only for the code

#### Scenario: Wrong code

- **WHEN** the user types a wrong code
- **THEN** the dialog says the pairing failed and lets them try again

#### Scenario: Discovery is not available

- **WHEN** the runner cannot discover phones on the network
- **THEN** the dialog says so and offers the code with a typed address

#### Scenario: Public address

- **WHEN** the address typed is a host name or a public IP
- **THEN** it is refused and the runner contacts nothing

### Requirement: Connect a phone by USB

The dialog SHALL show the steps to turn on USB debugging and SHALL notice a phone that is plugged in without any further action.

#### Scenario: Plugged in and allowed

- **WHEN** the user plugs in a phone with USB debugging on and accepts the prompt on it
- **THEN** the dialog says the phone is connected

### Requirement: Say why a phone cannot be used

A phone that is detected and cannot be used SHALL be listed with its problem and what to do. A pairing that does not find the phone within 20 seconds SHALL show the likely causes and name the computer the phone must reach.

#### Scenario: Prompt not accepted

- **WHEN** a phone is plugged in and its prompt was not accepted
- **THEN** the panel says to unlock the phone and accept it

#### Scenario: No USB permission

- **WHEN** the runner's system user may not open the USB device
- **THEN** the panel says that it is a permission of the computer and how to give it

#### Scenario: Another network

- **WHEN** the phone is not found within 20 seconds
- **THEN** the dialog lists the likely causes and names the runner's computer

#### Scenario: No phone by USB

- **WHEN** no phone shows up by USB within 15 seconds
- **THEN** the dialog lists the likely causes (cable, port, USB debugging) and keeps looking

#### Scenario: A cable without data

- **WHEN** the kernel of a Linux runner noticed a USB device and could not read it
- **THEN** the dialog says so and suggests another cable, another port or Wi-Fi

### Requirement: Known phones come back

The system SHALL remember the phones that were connected. It SHALL reconnect a paired phone that is reachable without pairing again. A phone connected in two ways SHALL count as one device, for the user, for agents and for reservations. The user SHALL be able to forget a phone.

#### Scenario: Reconnect

- **WHEN** a paired phone is on the network with Wireless debugging on and the user reconnects it
- **THEN** it is connected without a code

#### Scenario: Wireless debugging is off

- **WHEN** the user reconnects a phone that is not found
- **THEN** the panel says to turn on Wireless debugging on it

#### Scenario: USB and Wi-Fi at once

- **WHEN** the same phone is connected both ways and an agent uses a device without naming one
- **THEN** the agent gets that phone and is not asked to choose
- **AND** another thread can use it by neither way

#### Scenario: Forget

- **WHEN** the user forgets a phone
- **THEN** it is disconnected and no longer listed
- **AND** the user is told that access is revoked on the phone

### Requirement: An agent can ask for a phone

An agent that may use devices SHALL be able to ask its thread's owner to connect a phone. If one is free, it SHALL be reserved and returned at once. Otherwise the call SHALL return without waiting and the thread SHALL show a card from which the owner connects one or declines. The thread SHALL be woken once with the outcome: the phone reserved for it, declined, or expired after 30 minutes. A pending request MUST survive a restart of the runner.

#### Scenario: A phone is free

- **WHEN** an agent asks for a phone and one that nobody holds is connected
- **THEN** the answer gives its serial, it is reserved for the thread, and no card asks for anything

#### Scenario: The owner connects one

- **WHEN** a thread waits for a phone and its owner connects one, from the card or the panel
- **THEN** the phone is reserved for that thread and its agent is woken with the serial

#### Scenario: Two threads wait

- **WHEN** two threads wait and one phone is connected
- **THEN** the thread that asked first gets it and the other keeps waiting

#### Scenario: Declined

- **WHEN** the owner declines
- **THEN** the agent is woken and told so, and the card shows it

#### Scenario: Nobody answers

- **WHEN** 30 minutes pass
- **THEN** the request expires and the agent is woken once with that

#### Scenario: The runner restarts

- **WHEN** the runner restarts while a request is pending
- **THEN** the request still stands and existing reservations are kept

#### Scenario: Someone else sees the thread

- **WHEN** a user who is not the owner opens the thread
- **THEN** the card shows the request with no way to answer it

### Requirement: The pairing secret stays with the owner

The QR code's password and the pairing code MUST NOT be given to an agent, written to a log or a file, or shown in the runner's process list. Another user MUST NOT be able to read or cancel a user's pairing or request.

#### Scenario: Failed pairing

- **WHEN** a pairing fails
- **THEN** neither the message nor the log holds the code or the password

#### Scenario: Another user

- **WHEN** a user asks for the pairing or the request of another user
- **THEN** the answer is the same as when it does not exist

### Requirement: Offered only where it works

Connecting a phone SHALL NOT be offered in a sandbox, nor when the runner does not support it. Agents that may not use devices SHALL NOT be offered the request. While connecting, the user SHALL be told that agents can operate the phone while it is connected.

#### Scenario: Sandbox

- **WHEN** a thread runs in an Android sandbox
- **THEN** its agent has no tool to ask for a phone and the panel shows no button for it

#### Scenario: Older runner

- **WHEN** the runner is from before this change
- **THEN** the panel works as before, without the button
