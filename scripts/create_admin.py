import firebase_admin
from firebase_admin import credentials, auth, firestore
import sys

# Usage: python create_admin.py <email> <password> <name> [phone_number]
# Prerequisite: pip install firebase-admin

# REPLACE WITH PATH TO YOUR SERVICE ACCOUNT KEY JSON FILE
# Go to Project Settings > Service accounts > Generate new private key
SERVICE_ACCOUNT_PATH = 'parikshyantra-db-firebase-adminsdk-fbsvc-506f76deb1.json' 

def create_admin(email, password, name, phone_number=None):
    try:
        # Initialize SDK
        if not firebase_admin._apps:
            cred = credentials.Certificate(SERVICE_ACCOUNT_PATH)
            firebase_admin.initialize_app(cred)
        
        db = firestore.client()

        # 1. Create User in Auth
        print(f"Creating user {email}...")
        try:
            user_args = {
                'email': email,
                'password': password,
                'display_name': name
            }
            if phone_number:
                user_args['phone_number'] = phone_number

            user = auth.create_user(**user_args)
            uid = user.uid
            print(f"User created: {uid}")
        except auth.EmailAlreadyExistsError:
            print("User already exists. Fetching UID...")
            user = auth.get_user_by_email(email)
            uid = user.uid
            # Optional: Update phone number if existing user? 
            # if phone_number: auth.update_user(uid, phone_number=phone_number)
        except Exception as e:
             # Handle phone number errors (formatting etc)
             print(f"Error creating auth user: {e}")
             return
        
        # 2. Set Custom Claims
        print("Setting custom claims (role='admin')...")
        auth.set_custom_user_claims(uid, {'admin': True})
        
        # 3. Create/Update User in Firestore
        print("Updating Firestore profile...")
        data = {
            'name': name,
            'email': email,
            'role': 'admin',
            'createdAt': firestore.SERVER_TIMESTAMP
        }
        if phone_number:
            data['phoneNumber'] = phone_number

        db.collection('users').document(uid).set(data, merge=True)
        
        print("Success! Admin user created and configured.")
        print(f"Login at: /admin/login")

    except Exception as e:
        print(f"Error: {e}")

if __name__ == '__main__':
    if len(sys.argv) < 4:
        print("Usage: python create_admin.py <email> <password> <name> [phone_number]")
       
    else:
        phone = sys.argv[4] if len(sys.argv) > 4 else None
        create_admin(sys.argv[1], sys.argv[2], sys.argv[3], phone)
